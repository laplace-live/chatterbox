import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import type { ClosedAccount, SpaceBlocker } from './unlock-status'

import { loadWithMocks } from '../testing/load-with-mocks'
import { readPath } from './utils'

const GET_INFO_BY_USER = 'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=1'
const ACC_RELATION = 'https://api.bilibili.com/x/space/wbi/acc/relation?mid=2'
const ACC_INFO = 'https://api.bilibili.com/x/space/wbi/acc/info?mid=2'

interface FakeResponse {
  url: string
  body: string
}

const BLOCK_REMOVED_LOG = '[LAPLACE Chatterbox] Blacklist livestream block removed'

/** fetch-hijack installed on a fake `Response.prototype`, reporting into fresh unlock signals. */
async function loadHijack() {
  const logs: string[] = []
  const status = {
    liveForbidUnlocked: signal(false),
    spaceBlockUnlocked: signal<SpaceBlocker | null>(null),
    spaceAccountRestored: signal<ClosedAccount | null>(null),
  }
  const proto = {
    async json(this: FakeResponse): Promise<unknown> {
      return JSON.parse(this.body)
    },
    async text(this: FakeResponse): Promise<string> {
      return this.body
    },
  }
  await loadWithMocks(
    new URL('./fetch-hijack.ts', import.meta.url),
    {
      $: { unsafeWindow: { Response: { prototype: proto } } },
      './danmaku-limit': { applyGetInfoByUserDanmakuLength: () => {} },
      './fans-medal-room': { applyGetInfoByUserMedal: () => {} },
      './unlock-status': status,
    },
    {
      location: { hostname: 'space.bilibili.com' },
      console: { log: (...args: unknown[]) => logs.push(args.join(' ')), error: () => {} },
    }
  )
  const reply = (url: string, body: unknown) => proto.json.call({ url, body: JSON.stringify(body) })
  const replyText = async (url: string, body: unknown): Promise<unknown> =>
    JSON.parse(await proto.text.call({ url, body: JSON.stringify(body) }))
  return { status, reply, replyText, logs }
}

const forbidLive = (isForbid: boolean) => ({
  code: 0,
  data: { forbid_live: { is_forbid: isForbid, forbid_text: isForbid ? '你已被拉黑' : '' } },
})

const relation = (mine: number, theirs: number) => ({
  code: 0,
  data: { relation: { attribute: mine }, be_relation: { attribute: theirs } },
})

describe('getInfoByUser', () => {
  test('flags a lifted 拉黑 and clears it on a reply without one', async () => {
    const { status, reply } = await loadHijack()
    const data = await reply(GET_INFO_BY_USER, forbidLive(true))
    expect(readPath(data, 'data', 'forbid_live')).toEqual({ is_forbid: false, forbid_text: '' })
    expect(status.liveForbidUnlocked.value).toBe(true)

    await reply(GET_INFO_BY_USER, forbidLive(false))
    expect(status.liveForbidUnlocked.value).toBe(false)
  })

  test('logs a removal only when there was a 拉黑 to remove', async () => {
    const { reply, logs } = await loadHijack()
    await reply(GET_INFO_BY_USER, forbidLive(false))
    expect(logs).not.toContain(BLOCK_REMOVED_LOG)

    await reply(GET_INFO_BY_USER, forbidLive(true))
    expect(logs).toContain(BLOCK_REMOVED_LOG)
  })

  test('the text() path flags it too', async () => {
    const { status, replyText } = await loadHijack()
    const data = await replyText(GET_INFO_BY_USER, forbidLive(true))
    expect(readPath(data, 'data', 'forbid_live', 'is_forbid')).toBe(false)
    expect(status.liveForbidUnlocked.value).toBe(true)
  })
})

describe('acc/relation', () => {
  test('names who blocked, preferring our own block, and clears for the next user', async () => {
    const { status, reply } = await loadHijack()
    const data = await reply(ACC_RELATION, relation(128, 128))
    expect(readPath(data, 'data')).toEqual(relation(0, 0).data)
    expect(status.spaceBlockUnlocked.value).toBe('me')

    await reply(ACC_RELATION, relation(0, 128))
    expect(status.spaceBlockUnlocked.value).toBe('them')

    await reply(ACC_RELATION, relation(2, 0))
    expect(status.spaceBlockUnlocked.value).toBeNull()
  })
})

describe('acc/info', () => {
  test('flags a revived 注销 or 封禁 account and clears for a normal one', async () => {
    const { status, reply } = await loadHijack()
    const revived = await reply(ACC_INFO, { code: -404, message: '啥都木有' })
    expect(readPath(revived, 'code')).toBe(0)
    expect(readPath(revived, 'data', 'mid')).toBe(2)
    expect(status.spaceAccountRestored.value).toBe('deleted')

    const banned = await reply(ACC_INFO, { code: 0, data: { mid: 2, silence: 1, control: 1 } })
    expect(readPath(banned, 'data')).toEqual({ mid: 2, silence: 0, control: 0 })
    expect(status.spaceAccountRestored.value).toBe('banned')

    await reply(ACC_INFO, { code: 0, data: { mid: 3, silence: 0, control: 0 } })
    expect(status.spaceAccountRestored.value).toBeNull()
  })

  test('the revived 注销 profile carries the fields the space SPA reads unguarded', async () => {
    const { reply } = await loadHijack()
    const revived = await reply(ACC_INFO, { code: -404, message: '啥都木有' })

    // As for a normal account with no notice and a hidden birthday.
    expect(readPath(revived, 'data', 'sys_notice')).toEqual({})
    expect(readPath(revived, 'data', 'birthday')).toBe('')
  })
})
