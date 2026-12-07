import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import * as chatSdk from '@laplace.live/chat-sdk'
import { SendGiftV2 } from '@laplace.live/chat-sdk/protobuf'
import { computed, effect, signal } from '@preact/signals'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

import type { RelayTextOptions, RelayTextResult } from './relay-send'

import { loadWithMocks } from '../testing/load-with-mocks'
import { keyOf } from '../testing/stored-live-event'
import { superChatMessage } from '../testing/super-chat-message'
import { createLiveEventStore, type LiveEventStore, mergeCaptured, type StoredSuperChat } from './live-event-db'
import * as utils from './utils'

const ROOM = 1001
const OTHER_ROOM = 2002
const SENT_AT = 1_795_880_000_000

interface MessageOptions {
  roomid?: number
  message?: string
  price?: number
  sendTime?: number
}

/** A `SUPER_CHAT_MESSAGE` as the socket sends it. */
function scMessage(scId: number, { roomid = ROOM, sendTime = SENT_AT + scId * 1000, ...data }: MessageOptions = {}) {
  return superChatMessage({ id: scId, message: `醒目留言 ${scId}`, ...data }, { roomid, sendTime })
}

/** The stored id of {@link scMessage}'s 醒目留言. */
const idOf = (scId: number, room = ROOM) => `${scMessage(scId).data.ts}:${room}:${scId}`

// The paid events below carry no `roomid`, like B站's, so they're filed under the page's room.
const AT = 1_795_880_100

/** A `SEND_GIFT` with what LAPLACE Chat's parser reads. */
function giftMessage(data: object = {}) {
  return {
    cmd: 'SEND_GIFT',
    data: {
      uid: 42,
      uname: '观众',
      face: 'http://i0.hdslb.com/bfs/face/a.jpg',
      giftName: '小花花',
      giftId: 31036,
      giftType: 0,
      action: '投喂',
      num: 2,
      price: 100,
      total_coin: 200,
      combo_total_coin: 200,
      coin_type: 'gold',
      batch_combo_id: `batch:gift:combo_id:42:1:31036:${AT}.0001`,
      timestamp: AT,
      medal_info: null,
      guard_level: 0,
      blind_gift: null,
      gift_info: { webp: 'https://i0.hdslb.com/bfs/live/gift.webp' },
      biz_source: 'Live',
      receive_user_info: { uid: 1, uname: '主播' },
      send_master: null,
      remain: 0,
      wealth_level: 0,
      ...data,
    },
  }
}

const toastMessage = {
  cmd: 'USER_TOAST_MSG_V2',
  data: {
    sender_uinfo: { uid: 43, base: { name: '舰长', face: '' } },
    guard_info: { guard_level: 3, role_name: '舰长', room_guard_count: 100, start_time: AT + 1 },
    pay_info: { price: 198_000, num: 1, unit: '月' },
    gift_info: { gift_id: 10003 },
    option: { color: '#00D1F1' },
    effect_info: { room_effect_id: 0 },
    toast_msg: '<%舰长%> 开通了舰长，今天是TA陪伴主播的第1天',
  },
}

const redPocketMessage = {
  cmd: 'POPULARITY_RED_POCKET_V2_START',
  data: {
    lot_id: 9001,
    sender_uid: 44,
    sender_name: '老板',
    sender_face: '',
    danmu: '老板大气！点点红包抽礼物',
    current_time: AT + 2,
    last_time: 180,
    total_price: 16_000,
    awards: [{ gift_id: 31212, gift_name: '打call', gift_pic: '', num: 2 }],
    icon_url: '',
  },
}

const redPocketWinnersMessage = {
  cmd: 'POPULARITY_RED_POCKET_V2_WINNER_LIST',
  data: { lot_id: 9001, winner_info: [[45, '幸运儿', 0, 0, false, {}, AT + 180]], awards: {} },
}

const lotteryMessage = {
  cmd: 'ANCHOR_LOT_START',
  data: {
    id: 7001,
    current_time: AT + 3,
    max_time: 600,
    award_name: '周边',
    award_num: 1,
    award_image: '',
    danmu: '冲冲冲',
    require_text: '当前主播粉丝勋章至少1级',
    gift_name: '',
    gift_num: 0,
    gift_id: 0,
    gift_price: 0,
  },
}

const lotteryWinnersMessage = {
  cmd: 'ANCHOR_LOT_AWARD',
  data: {
    id: 7001,
    award_name: '周边',
    award_num: 1,
    award_image: '',
    award_users: [{ uid: 46, uname: '中奖者', face: '', level: 1, color: 0 }],
  },
}

async function waitFor<T>(
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 2000
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== null && value !== undefined && value !== false) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

const newStore = () => createLiveEventStore(new IDBFactory(), IDBKeyRange)

/** `inner`, but each room read returns only after `release()`, with what storage held when it began. */
function holdLoads(inner: LiveEventStore) {
  const gate = Promise.withResolvers<void>()
  const store: LiveEventStore = {
    ...inner,
    listRoom: async room => {
      const rows = await inner.listRoom(room)
      await gate.promise
      return rows
    },
  }
  return { store, release: () => gate.resolve() }
}

interface TabOptions {
  store?: LiveEventStore | null
  roomId?: number | null
  csrf?: string | null
  relay?: (text: string, options: RelayTextOptions) => RelayTextResult
  autoMarkRead?: boolean
  waitLoaded?: boolean
}

/** A fresh copy of the module with its own tapped `JSON.parse`, stubbed sending, and `store` as storage. */
async function loadLiveEvents({
  store = newStore(),
  roomId = ROOM,
  csrf = 'csrf',
  relay,
  autoMarkRead = true,
}: TabOptions = {}) {
  const liveMessages = await loadWithMocks<typeof import('./live-messages')>(
    new URL('./live-messages.ts', import.meta.url),
    { './utils': utils }
  )
  const json = { parse: JSON.parse }
  liveMessages.installLiveMessageTap(json)
  const cachedRoomId = signal<number | null>(roomId)
  const giftTabAutoMarkRead = signal(autoMarkRead)
  const logs: string[] = []
  const relayText = mock(async (text: string, options: RelayTextOptions): Promise<RelayTextResult> => {
    if (relay) return relay(text, options)
    options.onPosted?.()
    return { status: 'sent', sent: 1, total: 1 }
  })
  const events = await loadWithMocks<typeof import('./live-events')>(new URL('./live-events.ts', import.meta.url), {
    '@laplace.live/chat-sdk': chatSdk,
    '@preact/signals': { computed, effect, signal },
    './api': { ensureRoomId: async () => cachedRoomId.peek() ?? ROOM, getCsrfToken: () => csrf },
    './live-event-db': { getLiveEventStore: () => store, mergeCaptured },
    './live-messages': liveMessages,
    './log': {
      appendLog: (message: unknown) => {
        logs.push(String(message))
      },
    },
    './relay-send': { relayText },
    './store': { cachedRoomId, giftTabAutoMarkRead },
    './utils': utils,
  })
  return {
    events,
    store,
    logs,
    relayText,
    cachedRoomId,
    giftTabAutoMarkRead,
    deliver: (msg: object) => {
      json.parse(JSON.stringify(msg))
    },
    ids: () => events.liveEvents.value.map(keyOf),
  }
}

const openTabs: (() => void)[] = []

afterEach(() => {
  for (const stop of openTabs.splice(0)) stop()
})

/** A live-room tab with the module started, by default once its room has loaded. */
async function openTab(options: TabOptions = {}) {
  const tab = await loadLiveEvents(options)
  tab.events.startLiveEvents()
  openTabs.push(tab.events.stopLiveEvents)
  if (options.waitLoaded ?? true) await waitFor(() => tab.events.liveEventsLoaded.value)
  return tab
}

/** The tab's only 醒目留言, once listed. */
async function listedSuperChat(tab: Awaited<ReturnType<typeof openTab>>): Promise<StoredSuperChat> {
  const [event] = await waitFor(() => tab.ids().length === 1 && tab.events.liveEvents.value)
  if (event.type !== 'superchat') throw new Error(`expected a 醒目留言, got ${event.type}`)
  return event
}

const { liveEventsFromMessage } = (await loadLiveEvents()).events
const superChatFromMessage = (msg: ReturnType<typeof scMessage>, fallbackRoomId: number | null) =>
  liveEventsFromMessage(msg, chatSdk.parseSuperChat, fallbackRoomId)

describe('liveEventsFromMessage', () => {
  test('files LAPLACE Chat’s record under the message’s room, unmarked', () => {
    const [sc] = superChatFromMessage(scMessage(7, { message: '加油', price: 50 }), null)
    expect(sc).toMatchObject({
      type: 'superchat',
      id: idOf(7),
      origin: ROOM,
      scId: 7,
      uid: 42,
      username: '观众',
      message: '加油',
      priceNormalized: 50,
      timestampNormalized: SENT_AT + 7000,
      read: false,
      sentAt: null,
      deleted: false,
    })
  })

  test('falls back to the page’s room', () => {
    const msg = { ...scMessage(7), roomid: 0 }
    expect(superChatFromMessage(msg, OTHER_ROOM)).toMatchObject([{ id: idOf(7, OTHER_ROOM), origin: OTHER_ROOM }])
  })

  test('needs a room to file it under', () => {
    expect(superChatFromMessage({ ...scMessage(7), roomid: 0 }, null)).toEqual([])
  })
})

describe('super chat list', () => {
  test('orders 醒目留言 sent in the same second by B站 id', async () => {
    const tab = await openTab()
    tab.deliver(scMessage(9, { sendTime: SENT_AT }))
    tab.deliver(scMessage(10, { sendTime: SENT_AT }))
    await waitFor(() => tab.ids().length === 2)
    expect(tab.ids()).toEqual([10, 9])
  })

  test('records new super chats newest first and stores them', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 2)
    expect(tab.ids()).toEqual([2, 1])
    expect(tab.events.superChatUnreadCount.value).toBe(2)
    expect((await store.listRoom(ROOM)).map(keyOf)).toEqual([1, 2])
  })

  test('stores other rooms’ super chats without listing them', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1, { roomid: OTHER_ROOM }))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 1)
    await waitFor(async () => (await store.listRoom(OTHER_ROOM)).length === 1)
    expect(tab.ids()).toEqual([2])
  })

  test('a reloaded page lists the room’s stored super chats with their marks', async () => {
    const store = newStore()
    const first = await openTab({ store })
    first.deliver(scMessage(1))
    first.deliver(scMessage(2))
    await waitFor(() => first.ids().length === 2)
    first.events.markLiveEvents([idOf(1)], { read: true })
    await waitFor(async () => (await store.listRoom(ROOM)).some(sc => sc.read))
    first.events.stopLiveEvents()

    const second = await openTab({ store })
    expect(second.events.liveEvents.value.map(sc => [keyOf(sc), sc.read])).toEqual([
      [2, false],
      [1, true],
    ])
  })

  test('a super chat delivered again keeps its read mark', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    await waitFor(() => tab.ids().length === 1)
    tab.events.markLiveEvents([idOf(1)], { read: true })
    tab.deliver(scMessage(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tab.events.liveEvents.value.map(sc => sc.read)).toEqual([true])
    expect((await store.listRoom(ROOM)).map(sc => sc.read)).toEqual([true])
  })

  test('flags super chats B站 deletes', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 2)
    tab.deliver({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', roomid: ROOM, data: { ids: [1] } })
    await waitFor(() => tab.events.liveEvents.value.some(sc => sc.deleted))
    expect(tab.events.liveEvents.value.map(sc => [keyOf(sc), sc.deleted])).toEqual([
      [2, false],
      [1, true],
    ])
    await waitFor(async () => (await store.listRoom(ROOM)).some(sc => sc.deleted))
  })

  test('flags a stored super chat B站 deletes while the room is still loading', async () => {
    const inner = newStore()
    const first = await openTab({ store: inner })
    first.deliver(scMessage(1))
    await waitFor(async () => (await inner.listRoom(ROOM)).length === 1)
    first.events.stopLiveEvents()

    const { store, release } = holdLoads(inner)
    const tab = await openTab({ store, waitLoaded: false })
    tab.deliver({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', roomid: ROOM, data: { ids: [1] } })
    await waitFor(async () => (await inner.listRoom(ROOM))[0]?.deleted)
    release()
    await waitFor(() => tab.events.liveEvents.value[0]?.deleted)
  })

  test('keeps super chats that arrive while the room is still loading', async () => {
    const { store, release } = holdLoads(newStore())
    const tab = await openTab({ store, waitLoaded: false })
    tab.deliver(scMessage(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tab.events.liveEventsLoaded.value).toBe(false)
    release()
    await waitFor(() => tab.ids().length === 1)
  })

  test('starts listing once the room id resolves', async () => {
    const store = newStore()
    const tab = await openTab({ store, roomId: null, waitLoaded: false })
    tab.deliver(scMessage(1))
    await waitFor(async () => (await store.listRoom(ROOM)).length === 1)
    expect(tab.events.liveEventsLoaded.value).toBe(false)
    tab.cachedRoomId.value = ROOM
    await waitFor(() => tab.ids().length === 1)
  })

  test('works for the session without storage', async () => {
    const tab = await openTab({ store: null })
    expect(tab.events.liveEventStorageError.value).not.toBeNull()
    tab.deliver(scMessage(1))
    await waitFor(() => tab.ids().length === 1)
    expect(await tab.events.purgeLiveEvents({ roomId: ROOM })).toBe(1)
    expect(tab.ids()).toEqual([])
  })
})

describe('paid events', () => {
  test('records paid gifts under LAPLACE Chat’s ids and skips free ones', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(giftMessage())
    tab.deliver(giftMessage({ giftName: '辣条', coin_type: 'silver', batch_combo_id: 'batch:gift:combo_id:2' }))
    await waitFor(async () => (await store.listRoom(ROOM)).length === 1)
    expect(tab.events.liveEvents.value).toMatchObject([
      {
        type: 'gift',
        id: `${AT}:${ROOM}:${AT}.0001:31036:0.2`,
        origin: ROOM,
        username: '观众',
        avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
        giftName: '小花花',
        giftAmount: 2,
        priceNormalized: 0.2,
        read: false,
        sentAt: null,
        deleted: false,
      },
    ])
  })

  test('records protobuf gifts, one per item of a batch', async () => {
    const pb = SendGiftV2.encode(
      SendGiftV2.fromPartial({
        uid: 42,
        uname: '观众',
        gift_item: [
          {
            gift_id: 32000,
            gift_name: '星月',
            num: 1,
            coin_type: 'gold',
            total_coin: 5000,
            timestamp: AT,
            action: '投喂',
          },
          {
            gift_id: 32001,
            gift_name: '星光',
            num: 2,
            coin_type: 'gold',
            total_coin: 1000,
            timestamp: AT,
            action: '投喂',
          },
          {
            gift_id: 32002,
            gift_name: '辣条',
            num: 1,
            coin_type: 'silver',
            total_coin: 100,
            timestamp: AT,
            action: '投喂',
          },
        ],
      })
    ).finish()
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver({ cmd: 'SEND_GIFT_V2', data: { dmscore: 1, pb: Buffer.from(pb).toString('base64') } })
    await waitFor(async () => (await store.listRoom(ROOM)).length === 2)
    const gifts = tab.events.liveEvents.value.map(
      event => event.type === 'gift' && `${event.giftName} ¥${event.priceNormalized}`
    )
    expect(gifts.sort()).toEqual(['星光 ¥1', '星月 ¥5'])
  })

  test('records 大航海, 红包 and 天选 with their results', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    for (const msg of [
      toastMessage,
      redPocketMessage,
      redPocketWinnersMessage,
      lotteryMessage,
      lotteryWinnersMessage,
    ]) {
      tab.deliver(msg)
    }
    await waitFor(async () => (await store.listRoom(ROOM)).length === 5)
    const byType = new Map(tab.events.liveEvents.value.map(event => [event.type, event]))
    expect(byType.get('toast')).toMatchObject({ username: '舰长', toastName: '舰长', priceNormalized: 198 })
    expect(byType.get('red-envelope-start')).toMatchObject({ username: '老板', priceNormalized: 20 })
    expect(byType.get('red-envelope-result')).toMatchObject({ id: `0:${ROOM}:9001:red-envelope-result` })
    expect(byType.get('lottery-start')).toMatchObject({ rewardName: '周边', requirement: '当前主播粉丝勋章至少1级' })
    expect(byType.get('lottery-result')).toMatchObject({ rewardName: '周边', list: [{ uid: 46, uname: '中奖者' }] })
  })

  test('the unread badge counts only 醒目留言', async () => {
    const tab = await openTab()
    tab.deliver(scMessage(1))
    tab.deliver(giftMessage())
    tab.deliver(toastMessage)
    await waitFor(() => tab.ids().length === 3)
    expect(tab.events.superChatUnreadCount.value).toBe(1)
  })
})

describe('relaySuperChat', () => {
  test('sends the message wrapped in 【】 as a 醒目留言 relay and marks it sent', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1, { message: '主播加油' }))
    const sc = await listedSuperChat(tab)
    await tab.events.relaySuperChat(sc)
    expect(tab.relayText).toHaveBeenCalledTimes(1)
    const [text, options] = tab.relayText.mock.calls[0]
    expect(text).toBe('主播加油')
    expect(options).toMatchObject({
      roomId: ROOM,
      csrfToken: 'csrf',
      label: '醒目留言',
      source: 'superchat',
      wrapBrackets: true,
    })
    expect(tab.events.liveEvents.value[0].sentAt).toBeNumber()
    await waitFor(async () => (await store.listRoom(ROOM))[0].sentAt !== null)
    expect(tab.events.superChatsSending.value.size).toBe(0)
  })

  test('marks sent and read in storage and decrements unread count when giftTabAutoMarkRead is enabled', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 2)
    expect(tab.events.superChatUnreadCount.value).toBe(2)

    const target = tab.events.liveEvents.value[0]
    expect(target.type).toBe('superchat')
    if (target.type !== 'superchat') return

    await tab.events.relaySuperChat(target)
    const updated = tab.events.liveEvents.value.find(item => item.id === target.id)
    expect(updated?.sentAt).toBeNumber()
    expect(updated?.read).toBe(true)
    expect(tab.events.superChatUnreadCount.value).toBe(1)

    await waitFor(async () => {
      const stored = (await store.listRoom(ROOM)).find(item => item.id === target.id)
      return stored?.sentAt !== null && stored?.read === true
    })
  })

  test('only marks sentAt and keeps read false when giftTabAutoMarkRead is disabled', async () => {
    const store = newStore()
    const tab = await openTab({ store, autoMarkRead: false })
    tab.deliver(scMessage(1))
    const sc = await listedSuperChat(tab)

    await tab.events.relaySuperChat(sc)
    expect(tab.events.liveEvents.value[0].sentAt).toBeNumber()
    expect(tab.events.liveEvents.value[0].read).toBe(false)
    expect(tab.events.superChatUnreadCount.value).toBe(1)

    await waitFor(async () => (await store.listRoom(ROOM))[0].sentAt !== null)
    expect((await store.listRoom(ROOM))[0].read).toBe(false)
  })

  test('marks it sent once anything posts, but keeps read false on partial relays', async () => {
    const store = newStore()
    const tab = await openTab({
      store,
      relay: (_text, options) => {
        options.onPosted?.()
        return { status: 'partial', sent: 0, total: 1, error: '内容违规' }
      },
    })
    tab.deliver(scMessage(1))
    const sc = await listedSuperChat(tab)
    await tab.events.relaySuperChat(sc)
    expect(tab.events.liveEvents.value[0].sentAt).toBeNumber()
    expect(tab.events.liveEvents.value[0].read).toBe(false)
    await waitFor(async () => (await store.listRoom(ROOM))[0].sentAt !== null)
    expect((await store.listRoom(ROOM))[0].read).toBe(false)
  })

  test('a relay that posted nothing leaves it unsent and unread', async () => {
    const store = newStore()
    const tab = await openTab({
      store,
      relay: () => ({ status: 'failed', sent: 0, total: 1, error: '内容违规' }),
    })
    tab.deliver(scMessage(1))
    const sc = await listedSuperChat(tab)
    await tab.events.relaySuperChat(sc)
    expect(tab.events.liveEvents.value[0].sentAt).toBeNull()
    expect(tab.events.liveEvents.value[0].read).toBe(false)
    await waitFor(async () => (await store.listRoom(ROOM)).length === 1)
    expect((await store.listRoom(ROOM))[0]).toMatchObject({ sentAt: null, read: false })
  })

  test('says why when replacement rules empty the message', async () => {
    const tab = await openTab({
      relay: () => ({ status: 'failed', sent: 0, total: 0, error: '替换规则处理后内容为空' }),
    })
    tab.deliver(scMessage(1))
    const sc = await listedSuperChat(tab)
    await tab.events.relaySuperChat(sc)
    expect(tab.logs).toEqual(['⚠️ 醒目留言未发送：替换规则处理后内容为空'])
  })

  test('needs a login', async () => {
    const tab = await openTab({ csrf: null })
    tab.deliver(scMessage(1))
    const sc = await listedSuperChat(tab)
    await tab.events.relaySuperChat(sc)
    expect(tab.relayText).not.toHaveBeenCalled()
    expect(tab.logs).toEqual(['❌ 未找到登录信息，请先登录 Bilibili'])
  })
})

describe('across tabs', () => {
  test('read marks reach another tab on the same room', async () => {
    const store = newStore()
    const a = await openTab({ store })
    const b = await openTab({ store })
    a.deliver(scMessage(1))
    b.deliver(scMessage(1))
    await waitFor(() => a.ids().length === 1 && b.ids().length === 1)
    const version = b.events.liveEventListVersion.value
    a.events.markLiveEvents([idOf(1)], { read: true })
    await waitFor(() => b.events.liveEvents.value[0]?.read)
    // Same rows, so the view keeps its measurements and scroll position.
    expect(b.events.liveEventListVersion.value).toBe(version)
  })

  test('a re-read that fails keeps the list', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      let failReads = false
      const flaky: LiveEventStore = {
        ...inner,
        listRoom: async room => {
          if (failReads) throw new Error('read failed')
          return inner.listRoom(room)
        },
      }
      const a = await openTab({ store: flaky })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      b.deliver(scMessage(1))
      await waitFor(() => a.ids().length === 1 && b.ids().length === 1)
      failReads = true
      b.events.markLiveEvents([idOf(1)], { read: true })
      await waitFor(() => a.events.liveEventStorageError.value)
      expect(a.ids()).toEqual([1])
      expect(consoleError).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a re-read keeps a 醒目留言 that failed to save, until a purge covers it', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      const store: LiveEventStore = {
        ...inner,
        putCaptured: async event => {
          if (keyOf(event) === 1) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      a.deliver(scMessage(2))
      b.deliver(scMessage(2))
      await waitFor(() => a.ids().length === 2 && b.ids().length === 1 && a.events.liveEventStorageError.value)
      // The other tab's mark makes this one re-read storage, which never got #1.
      b.events.markLiveEvents([idOf(2)], { read: true })
      await waitFor(() => a.events.liveEvents.value.find(sc => keyOf(sc) === 2)?.read)
      expect(a.ids()).toEqual([2, 1])
      // Counts include it, even for a scope where it is the only match (#1 is older than #2).
      expect(await a.events.countLiveEvents({ roomId: ROOM, before: SENT_AT + 1500 })).toBe(1)
      expect(await a.events.countLiveEvents({ roomId: ROOM })).toBe(2)
      expect(await a.events.purgeLiveEvents({ roomId: ROOM })).toBe(2)
      expect(a.ids()).toEqual([])
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a mark that failed to save survives re-reads until a later write saves it', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      let failMarks = true
      const store: LiveEventStore = {
        ...inner,
        mark: async (ids, marks) => {
          if (failMarks) throw new Error('quota exceeded')
          return inner.mark(ids, marks)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      for (const tab of [a, b]) {
        tab.deliver(scMessage(1))
        tab.deliver(scMessage(2))
      }
      await waitFor(() => a.ids().length === 2 && b.ids().length === 2)
      const readOf = (scId: number) => a.events.liveEvents.value.find(sc => keyOf(sc) === scId)?.read
      a.events.markLiveEvents([idOf(1)], { read: true })
      await waitFor(() => a.events.liveEventStorageError.value)
      // The other tab's mark makes this one re-read storage, which never got the read mark on #1.
      b.events.markLiveEvents([idOf(2)], { read: true })
      await waitFor(() => readOf(2))
      expect(readOf(1)).toBe(true)

      // Once a write saves the field, storage decides it again.
      failMarks = false
      a.events.markLiveEvents([idOf(1)], { read: true })
      await waitFor(async () => (await inner.listRoom(ROOM)).find(sc => keyOf(sc) === 1)?.read)
      b.events.markLiveEvents([idOf(1)], { read: false })
      await waitFor(() => readOf(1) === false)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a 醒目留言 that reaches storage on a later delivery keeps the marks it got meanwhile', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      let failing = true
      const store: LiveEventStore = {
        ...inner,
        putCaptured: async event => {
          if (failing) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const tab = await openTab({ store })
      tab.deliver(scMessage(1))
      await waitFor(() => tab.ids().length === 1 && tab.events.liveEventStorageError.value)
      // Storage has no row to mark yet, so only the in-memory copy carries it.
      tab.events.markLiveEvents([idOf(1)], { read: true, sentAt: 5 })
      failing = false
      tab.deliver(scMessage(1))
      await waitFor(async () => (await inner.listRoom(ROOM))[0]?.sentAt === 5)
      expect((await inner.listRoom(ROOM))[0].read).toBe(true)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('counts a 醒目留言 once after another tab saves the copy this tab could not', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      const store: LiveEventStore = {
        ...inner,
        putCaptured: async () => {
          throw new Error('quota exceeded')
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      await waitFor(() => a.ids().length === 1 && a.events.liveEventStorageError.value)
      b.deliver(scMessage(1))
      await waitFor(async () => (await inner.listRoom(ROOM)).length === 1)
      expect(await a.events.countLiveEvents({ roomId: ROOM })).toBe(1)
      expect(await a.events.purgeLiveEvents({ roomId: ROOM })).toBe(1)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a purge in another tab drops a 醒目留言 this tab failed to save', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      const store: LiveEventStore = {
        ...inner,
        putCaptured: async event => {
          if (keyOf(event) === 1) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      await waitFor(() => a.ids().length === 1 && a.events.liveEventStorageError.value)
      await b.events.purgeLiveEvents({ roomId: ROOM })
      await waitFor(() => a.ids().length === 0)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('once storage has a 醒目留言 this tab failed to save, the stored copy wins', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const inner = newStore()
      let failing = true
      const store: LiveEventStore = {
        ...inner,
        putCaptured: async event => {
          if (failing) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      b.deliver(scMessage(1))
      await waitFor(() => a.ids().length === 1 && b.ids().length === 1 && a.events.liveEventStorageError.value)
      failing = false
      b.events.markLiveEvents([idOf(1)], { read: true })
      await waitFor(() => a.events.liveEvents.value[0]?.read)
      // No longer pinned from memory: a later purge elsewhere removes it here as well.
      await b.events.purgeLiveEvents({ roomId: ROOM, before: Date.now() + 60_000 })
      await waitFor(() => a.ids().length === 0)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a purge empties every tab it covers', async () => {
    const store = newStore()
    const a = await openTab({ store })
    const b = await openTab({ store })
    a.deliver(scMessage(1, { sendTime: 1000 }))
    a.deliver(scMessage(2))
    b.deliver(scMessage(1, { sendTime: 1000 }))
    b.deliver(scMessage(2))
    await waitFor(() => a.ids().length === 2 && b.ids().length === 2)

    const version = b.events.liveEventListVersion.value
    expect(await a.events.countLiveEvents({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(await a.events.purgeLiveEvents({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(a.ids()).toEqual([2])
    await waitFor(() => b.ids().length === 1)
    expect(b.events.liveEventListVersion.value).toBe(version + 1)
    expect(a.logs).toContain('🧹 已删除 1 条礼物记录')

    await a.events.purgeLiveEvents({})
    await waitFor(() => b.ids().length === 0)
    expect(a.ids()).toEqual([])
  })
})
