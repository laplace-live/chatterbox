import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import * as chatSdk from '@laplace.live/chat-sdk'
import { computed, effect, signal } from '@preact/signals'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

import type { RelayTextOptions, RelayTextResult } from './relay-send'

import { loadWithMocks } from '../testing/load-with-mocks'
import { superChatMessage } from '../testing/super-chat-message'
import { createLiveEventStore, type LiveEventStore, mergeCaptured } from './live-event-db'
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
function scMessage(scId: number, { roomid = ROOM, message, price = 30, sendTime }: MessageOptions = {}) {
  return superChatMessage(
    { id: scId, message: message ?? `醒目留言 ${scId}`, price },
    { roomid, sendTime: sendTime ?? SENT_AT + scId * 1000 }
  )
}

/** The stored id of {@link scMessage}'s 醒目留言. */
function idOf(scId: number, { roomid = ROOM, sendTime }: MessageOptions = {}): string {
  return `${Math.floor((sendTime ?? SENT_AT + scId * 1000) / 1000)}:${roomid}:${scId}`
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

interface TabOptions {
  store?: LiveEventStore | null
  roomId?: number | null
  csrf?: string | null
  relay?: (text: string, options: RelayTextOptions) => RelayTextResult
  waitLoaded?: boolean
}

/** A fresh copy of the module with its own tapped `JSON.parse`, stubbed sending, and `store` as storage. */
async function loadSuperChats({ store = newStore(), roomId = ROOM, csrf = 'csrf', relay }: TabOptions = {}) {
  const liveMessages = await loadWithMocks<typeof import('./live-messages')>(
    new URL('./live-messages.ts', import.meta.url),
    { './utils': utils }
  )
  const json = { parse: JSON.parse }
  liveMessages.installLiveMessageTap(json)
  const cachedRoomId = signal<number | null>(roomId)
  const logs: string[] = []
  const relayText = mock(async (text: string, options: RelayTextOptions): Promise<RelayTextResult> => {
    if (relay) return relay(text, options)
    options.onPosted?.()
    return { status: 'sent', sent: 1, total: 1 }
  })
  const superchats = await loadWithMocks<typeof import('./superchats')>(new URL('./superchats.ts', import.meta.url), {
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
    './store': { cachedRoomId },
    './utils': utils,
  })
  return {
    superchats,
    store,
    logs,
    relayText,
    cachedRoomId,
    deliver: (msg: object) => {
      json.parse(JSON.stringify(msg))
    },
    ids: () => superchats.superChats.value.map(sc => sc.scId),
  }
}

const openTabs: (() => void)[] = []

afterEach(() => {
  for (const stop of openTabs.splice(0)) stop()
})

/** A live-room tab with the module started, by default once its room has loaded. */
async function openTab(options: TabOptions = {}) {
  const tab = await loadSuperChats(options)
  tab.superchats.startSuperChats()
  openTabs.push(tab.superchats.stopSuperChats)
  if (options.waitLoaded ?? true) await waitFor(() => tab.superchats.superChatsLoaded.value)
  return tab
}

const { superChatFromMessage } = (await loadSuperChats()).superchats

describe('superChatFromMessage', () => {
  test('files LAPLACE Chat’s record under the message’s room, unmarked', () => {
    expect(superChatFromMessage(scMessage(7, { message: '加油', price: 50 }), null)).toMatchObject({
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
    expect(superChatFromMessage(msg, OTHER_ROOM)).toMatchObject({
      id: idOf(7, { roomid: OTHER_ROOM }),
      origin: OTHER_ROOM,
    })
  })

  test('needs a room to file it under', () => {
    expect(superChatFromMessage({ ...scMessage(7), roomid: 0 }, null)).toBeNull()
  })
})

describe('super chat list', () => {
  test('records new super chats newest first and stores them', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 2)
    expect(tab.ids()).toEqual([2, 1])
    expect(tab.superchats.superChatUnreadCount.value).toBe(2)
    expect((await store.listRoom(ROOM)).map(sc => sc.scId)).toEqual([1, 2])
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
    first.superchats.toggleSuperChatRead(idOf(1))
    await waitFor(async () => (await store.listRoom(ROOM)).some(sc => sc.read))
    first.superchats.stopSuperChats()

    const second = await openTab({ store })
    expect(second.superchats.superChats.value.map(sc => [sc.scId, sc.read])).toEqual([
      [2, false],
      [1, true],
    ])
  })

  test('a super chat delivered again keeps its read mark', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    await waitFor(() => tab.ids().length === 1)
    tab.superchats.markSuperChats([idOf(1)], { read: true })
    tab.deliver(scMessage(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tab.superchats.superChats.value.map(sc => sc.read)).toEqual([true])
    expect((await store.listRoom(ROOM)).map(sc => sc.read)).toEqual([true])
  })

  test('flags super chats B站 deletes', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1))
    tab.deliver(scMessage(2))
    await waitFor(() => tab.ids().length === 2)
    tab.deliver({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', roomid: ROOM, data: { ids: [1] } })
    await waitFor(() => tab.superchats.superChats.value.some(sc => sc.deleted))
    expect(tab.superchats.superChats.value.map(sc => [sc.scId, sc.deleted])).toEqual([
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
    first.superchats.stopSuperChats()

    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const store: LiveEventStore = {
      ...inner,
      listRoom: async room => {
        await gate
        return inner.listRoom(room)
      },
    }
    const tab = await openTab({ store, waitLoaded: false })
    tab.deliver({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', roomid: ROOM, data: { ids: [1] } })
    await waitFor(async () => (await inner.listRoom(ROOM))[0]?.deleted)
    release()
    await waitFor(() => tab.superchats.superChats.value[0]?.deleted)
  })

  test('keeps super chats that arrive while the room is still loading', async () => {
    const inner = newStore()
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const store: LiveEventStore = {
      ...inner,
      listRoom: async room => {
        const rows = await inner.listRoom(room)
        await gate
        return rows
      },
    }
    const tab = await openTab({ store, waitLoaded: false })
    tab.deliver(scMessage(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tab.superchats.superChatsLoaded.value).toBe(false)
    release()
    await waitFor(() => tab.ids().length === 1)
  })

  test('starts listing once the room id resolves', async () => {
    const store = newStore()
    const tab = await openTab({ store, roomId: null, waitLoaded: false })
    tab.deliver(scMessage(1))
    await waitFor(async () => (await store.listRoom(ROOM)).length === 1)
    expect(tab.superchats.superChatsLoaded.value).toBe(false)
    tab.cachedRoomId.value = ROOM
    await waitFor(() => tab.ids().length === 1)
  })

  test('works for the session without storage', async () => {
    const tab = await openTab({ store: null })
    expect(tab.superchats.superChatStorageError.value).not.toBeNull()
    tab.deliver(scMessage(1))
    await waitFor(() => tab.ids().length === 1)
    expect(await tab.superchats.purgeSuperChats({ roomId: ROOM })).toBe(1)
    expect(tab.ids()).toEqual([])
  })
})

describe('relaySuperChat', () => {
  test('sends the message wrapped in 【】 as a 醒目留言 relay and marks it sent', async () => {
    const store = newStore()
    const tab = await openTab({ store })
    tab.deliver(scMessage(1, { message: '主播加油' }))
    const [sc] = await waitFor(() => tab.ids().length === 1 && tab.superchats.superChats.value)
    await tab.superchats.relaySuperChat(sc)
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
    expect(tab.superchats.superChats.value[0].sentAt).toBeNumber()
    await waitFor(async () => (await store.listRoom(ROOM))[0].sentAt !== null)
    expect(tab.superchats.superChatsSending.value.size).toBe(0)
  })

  test('marks it sent once anything posts, even when the relay ends without full success', async () => {
    const tab = await openTab({
      relay: (_text, options) => {
        options.onPosted?.()
        return { status: 'partial', sent: 0, total: 1, error: '内容违规' }
      },
    })
    tab.deliver(scMessage(1))
    const [sc] = await waitFor(() => tab.ids().length === 1 && tab.superchats.superChats.value)
    await tab.superchats.relaySuperChat(sc)
    expect(tab.superchats.superChats.value[0].sentAt).toBeNumber()
  })

  test('a relay that posted nothing leaves it unsent', async () => {
    const tab = await openTab({ relay: () => ({ status: 'failed', sent: 0, total: 1, error: '内容违规' }) })
    tab.deliver(scMessage(1))
    const [sc] = await waitFor(() => tab.ids().length === 1 && tab.superchats.superChats.value)
    await tab.superchats.relaySuperChat(sc)
    expect(tab.superchats.superChats.value[0].sentAt).toBeNull()
  })

  test('says why when replacement rules empty the message', async () => {
    const tab = await openTab({
      relay: () => ({ status: 'failed', sent: 0, total: 0, error: '替换规则处理后内容为空' }),
    })
    tab.deliver(scMessage(1))
    const [sc] = await waitFor(() => tab.ids().length === 1 && tab.superchats.superChats.value)
    await tab.superchats.relaySuperChat(sc)
    expect(tab.logs).toEqual(['⚠️ 醒目留言未发送：替换规则处理后内容为空'])
  })

  test('needs a login', async () => {
    const tab = await openTab({ csrf: null })
    tab.deliver(scMessage(1))
    const [sc] = await waitFor(() => tab.ids().length === 1 && tab.superchats.superChats.value)
    await tab.superchats.relaySuperChat(sc)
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
    const version = b.superchats.superChatListVersion.value
    a.superchats.markSuperChats([idOf(1)], { read: true })
    await waitFor(() => b.superchats.superChats.value[0]?.read)
    // Same rows, so the view keeps its measurements and scroll position.
    expect(b.superchats.superChatListVersion.value).toBe(version)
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
      b.superchats.markSuperChats([idOf(1)], { read: true })
      await waitFor(() => a.superchats.superChatStorageError.value)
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
          if (event.scId === 1) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      a.deliver(scMessage(2))
      b.deliver(scMessage(2))
      await waitFor(() => a.ids().length === 2 && b.ids().length === 1 && a.superchats.superChatStorageError.value)
      // The other tab's mark makes this one re-read storage, which never got #1.
      b.superchats.markSuperChats([idOf(2)], { read: true })
      await waitFor(() => a.superchats.superChats.value.find(sc => sc.scId === 2)?.read)
      expect(a.ids()).toEqual([2, 1])
      // Counts include it, even for a scope where it is the only match (#1 is older than #2).
      expect(await a.superchats.countSuperChats({ roomId: ROOM, before: SENT_AT + 1500 })).toBe(1)
      expect(await a.superchats.countSuperChats({ roomId: ROOM })).toBe(2)
      expect(await a.superchats.purgeSuperChats({ roomId: ROOM })).toBe(2)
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
      const readOf = (scId: number) => a.superchats.superChats.value.find(sc => sc.scId === scId)?.read
      a.superchats.markSuperChats([idOf(1)], { read: true })
      await waitFor(() => a.superchats.superChatStorageError.value)
      // The other tab's mark makes this one re-read storage, which never got the read mark on #1.
      b.superchats.markSuperChats([idOf(2)], { read: true })
      await waitFor(() => readOf(2))
      expect(readOf(1)).toBe(true)

      // Once a write saves the field, storage decides it again.
      failMarks = false
      a.superchats.markSuperChats([idOf(1)], { read: true })
      await waitFor(async () => (await inner.listRoom(ROOM)).find(sc => sc.scId === 1)?.read)
      b.superchats.markSuperChats([idOf(1)], { read: false })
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
      await waitFor(() => tab.ids().length === 1 && tab.superchats.superChatStorageError.value)
      // Storage has no row to mark yet, so only the in-memory copy carries it.
      tab.superchats.markSuperChats([idOf(1)], { read: true, sentAt: 5 })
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
      await waitFor(() => a.ids().length === 1 && a.superchats.superChatStorageError.value)
      b.deliver(scMessage(1))
      await waitFor(async () => (await inner.listRoom(ROOM)).length === 1)
      expect(await a.superchats.countSuperChats({ roomId: ROOM })).toBe(1)
      expect(await a.superchats.purgeSuperChats({ roomId: ROOM })).toBe(1)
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
          if (event.scId === 1) throw new Error('quota exceeded')
          return inner.putCaptured(event)
        },
      }
      const a = await openTab({ store })
      const b = await openTab({ store: inner })
      a.deliver(scMessage(1))
      await waitFor(() => a.ids().length === 1 && a.superchats.superChatStorageError.value)
      await b.superchats.purgeSuperChats({ roomId: ROOM })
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
      await waitFor(() => a.ids().length === 1 && b.ids().length === 1 && a.superchats.superChatStorageError.value)
      failing = false
      b.superchats.markSuperChats([idOf(1)], { read: true })
      await waitFor(() => a.superchats.superChats.value[0]?.read)
      // No longer pinned from memory: a later purge elsewhere removes it here as well.
      await b.superchats.purgeSuperChats({ roomId: ROOM, before: Date.now() + 60_000 })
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

    const version = b.superchats.superChatListVersion.value
    expect(await a.superchats.countSuperChats({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(await a.superchats.purgeSuperChats({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(a.ids()).toEqual([2])
    await waitFor(() => b.ids().length === 1)
    expect(b.superchats.superChatListVersion.value).toBe(version + 1)
    expect(a.logs).toContain('🧹 已删除 1 条醒目留言记录')

    await a.superchats.purgeSuperChats({})
    await waitFor(() => b.ids().length === 0)
    expect(a.ids()).toEqual([])
  })
})
