import { expect, mock, test } from 'bun:test'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as constants from './const'
import * as danmakuLimit from './danmaku-limit'
import * as medalRoom from './fans-medal-room'
import * as utils from './utils'

/** Fresh api module whose `fetch` answers with `body` (a `Response` as-is); GM-backed imports are stubbed. */
async function loadApi(body: unknown) {
  const fetch = mock(async (_url: string, _init?: RequestInit) =>
    body instanceof Response ? body : Response.json(body)
  )
  const api = await loadWithMocks<typeof import('./api')>(
    new URL('./api.ts', import.meta.url),
    {
      './const': constants,
      './danmaku-limit': danmakuLimit,
      './emoticon': { isEmoticonUnique: () => false },
      './fans-medal-room': medalRoom,
      './store': {},
      './utils': utils,
      './wbi': { cachedWbiKeys: null, encodeWbi: () => '' },
    },
    { fetch }
  )
  return { api, fetch }
}

const sendReplies: [label: string, body: unknown, result: Record<string, unknown>][] = [
  [
    'code 0 with an empty message is accepted',
    { code: 0, data: {}, message: '', msg: '' },
    { success: true, message: 'hi' },
  ],
  [
    'a rejection message is the error, even with code 0',
    { code: 0, data: {}, message: 'f', msg: 'f' },
    { success: false, error: 'f', rejected: true },
  ],
  [
    'a non-zero code fails even without a message',
    { code: 10030, message: '' },
    { success: false, error: 'code 10030', rejected: true },
  ],
  [
    'a non-zero code reports msg when message is empty',
    { code: 10030, message: '', msg: '您发送弹幕的频率过快' },
    { success: false, error: '您发送弹幕的频率过快', rejected: true },
  ],
  ['a response without code or message is accepted', { data: {} }, { success: true }],
]

test.each(sendReplies)('%s', async (_label, body, result) => {
  const { api, fetch } = await loadApi(body)
  expect(await api.sendDanmaku('hi', 1, 'csrf')).toMatchObject(result)
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('an unreadable response fails without counting as a rejection', async () => {
  const { api } = await loadApi(new Response('<html>Bad Gateway</html>', { status: 502 }))
  const result = await api.sendDanmaku('hi', 1, 'csrf')
  expect(result).toMatchObject({ success: false })
  expect(result.rejected).toBeUndefined()
})

test('fetchUserCard asks once per uid and keeps the card', async () => {
  const { api, fetch } = await loadApi({ code: 0, message: 'OK', data: { card: { name: '观众' }, follower: 3 } })
  const [first, second] = await Promise.all([api.fetchUserCard(42), api.fetchUserCard(42)])
  expect(first).toBe(second)
  expect(first.follower).toBe(3)
  await api.fetchUserCard(43)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    [42, 43].map(uid => `${constants.BASE_URL.BILIBILI_USER_CARD}?mid=${uid}`)
  )
  // Without a timeout, a stalled request would stay cached.
  expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
})

test('fetchUserCard rejects with B站’s message and asks again next time', async () => {
  const { api, fetch } = await loadApi({ code: -404, message: '啥都木有' })
  await expect(api.fetchUserCard(42)).rejects.toThrow('啥都木有')
  await expect(api.fetchUserCard(42)).rejects.toThrow('啥都木有')
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('fetchDanmakuMaxLength populates roomDanmakuUnits and the room medal from getInfoByUser', async () => {
  danmakuLimit.resetRoomDanmakuLimits()
  medalRoom.resetRoomDisplayedMedals()
  try {
    const { api, fetch } = await loadApi({
      code: 0,
      data: {
        property: { danmu: { length: 60 } },
        medal: { curr_show: { name: '艾薯条', level: 27, id: 510698, ruid: 1521415 } },
      },
    })
    await api.fetchDanmakuMaxLength(12345)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(calledUrl).toBe(`${constants.BASE_URL.BILIBILI_GET_INFO_BY_USER}?room_id=12345`)
    expect(calledInit).toMatchObject({ method: 'GET', credentials: 'include' })
    expect(calledInit.signal).toBeInstanceOf(AbortSignal)
    expect(danmakuLimit.roomDanmakuUnits.peek()).toBe(60)
    danmakuLimit.cachedRoomId.value = 12345
    expect(medalRoom.roomDisplayedMedal.peek()?.medalName).toBe('艾薯条')
  } finally {
    danmakuLimit.resetRoomDanmakuLimits()
    medalRoom.resetRoomDisplayedMedals()
  }
})
