import { describe, expect, test } from 'bun:test'
import { parseSuperChat } from '@laplace.live/chat-sdk'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

import { keyOf, storedLiveEvent } from '../testing/stored-live-event'
import { superChatMessage } from '../testing/super-chat-message'
import { createLiveEventStore, isStoredLiveEvent, type StoredSuperChat } from './live-event-db'

const ROOM = 1001
const OTHER_ROOM = 2002

/** A stored 醒目留言 sent `scId` seconds after the epoch. */
function superChat(
  scId: number,
  { room = ROOM, ...overrides }: Partial<StoredSuperChat> & { room?: number } = {}
): StoredSuperChat {
  const parsed = parseSuperChat(superChatMessage({ id: scId, ts: scId, message: `第 ${scId} 条` }), room, 0)
  return { ...parsed, sentAt: null, ...overrides }
}

const gift = (id: string, fields: object = {}) =>
  storedLiveEvent({ type: 'gift', id, origin: ROOM, message: '小花花', timestampNormalized: 1000, ...fields })

const newStore = () => createLiveEventStore(new IDBFactory(), IDBKeyRange)

/** A database as v1 left it: trimmed rows keyed `superchat:<room>:<scId>`. */
function seedV1(factory: IDBFactory, rows: object[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open('laplace-chatterbox', 1)
    request.onupgradeneeded = () => {
      const events = request.result.createObjectStore('events', { keyPath: 'id' })
      events.createIndex('roomId_timestamp', ['roomId', 'timestamp'])
      events.createIndex('timestamp', 'timestamp')
      for (const row of rows) events.put(row)
    }
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
    request.onerror = () => reject(request.error)
  })
}

function v1Row(roomId: number, scId: number, overrides: object = {}) {
  return {
    id: `superchat:${roomId}:${scId}`,
    type: 'superchat',
    roomId,
    scId,
    uid: 42,
    uname: '观众',
    message: '加油',
    price: 50,
    timestamp: 1_795_880_007_250,
    read: false,
    sentAt: null,
    deleted: false,
    ...overrides,
  }
}

describe('createLiveEventStore', () => {
  test('lists only the asked room, oldest first', async () => {
    const store = newStore()
    await store.putCaptured(superChat(3))
    await store.putCaptured(superChat(1))
    await store.putCaptured(superChat(2, { room: OTHER_ROOM }))
    await store.putCaptured(superChat(2))
    expect((await store.listRoom(ROOM)).map(keyOf)).toEqual([1, 2, 3])
    expect((await store.listRoom(OTHER_ROOM)).map(keyOf)).toEqual([2])
  })

  test('a redelivered event keeps the viewer’s marks and B站’s deletion', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.mark([superChat(1).id], { read: true, sentAt: 5, deleted: true })
    await store.putCaptured(superChat(1, { message: '更新后的内容' }))
    expect(await store.listRoom(ROOM)).toEqual([
      superChat(1, { message: '更新后的内容', read: true, sentAt: 5, deleted: true }),
    ])
  })

  test('marks never bring back a purged event', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.purge({ roomId: ROOM })
    await store.mark([superChat(1).id], { read: true })
    expect(await store.listRoom(ROOM)).toEqual([])
  })

  test('finds a room’s 醒目留言 by their B站 ids', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.putCaptured(superChat(2))
    await store.putCaptured(superChat(1, { room: OTHER_ROOM }))
    expect(await store.findSuperChatIds(ROOM, [1, 3])).toEqual([superChat(1).id])
    expect(await store.findSuperChatIds(OTHER_ROOM, [1, 2])).toEqual([superChat(1, { room: OTHER_ROOM }).id])
  })

  test('lists every kind together; deletions find only 醒目留言', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.putCaptured(gift('g', { timestampNormalized: 2000 }))
    expect((await store.listRoom(ROOM)).map(event => event.type)).toEqual(['superchat', 'gift'])
    expect(await store.findSuperChatIds(ROOM, [1])).toEqual([superChat(1).id])
  })

  test('counts and purges one room, optionally only events older than a cutoff', async () => {
    const store = newStore()
    for (const scId of [1, 2, 3]) await store.putCaptured(superChat(scId))
    await store.putCaptured(superChat(1, { room: OTHER_ROOM }))

    expect(await store.count({ roomId: ROOM })).toBe(3)
    // Strictly older: the event sent exactly at the cutoff stays.
    expect(await store.count({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(await store.purge({ roomId: ROOM, before: 2000 })).toBe(1)
    expect((await store.listRoom(ROOM)).map(keyOf)).toEqual([2, 3])
    expect(await store.listRoom(OTHER_ROOM)).toHaveLength(1)

    expect(await store.purge({ roomId: ROOM })).toBe(2)
    expect(await store.listRoom(ROOM)).toEqual([])
    expect(await store.listRoom(OTHER_ROOM)).toHaveLength(1)
  })

  test('purges every room by age or entirely', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.putCaptured(superChat(5, { room: OTHER_ROOM }))
    expect(await store.count({ before: 3000 })).toBe(1)
    expect(await store.purge({ before: 3000 })).toBe(1)
    expect(await store.count({})).toBe(1)
    expect(await store.purge({})).toBe(1)
    expect(await store.count({})).toBe(0)
  })

  test('upgrades v1 rows to LAPLACE Chat records, keeping their marks', async () => {
    const factory = new IDBFactory()
    await seedV1(factory, [
      v1Row(ROOM, 7, { read: true, sentAt: 5, deleted: true }),
      v1Row(OTHER_ROOM, 8),
      { id: 'superchat:1001:9', type: 'superchat', roomId: ROOM },
    ])
    const store = createLiveEventStore(factory, IDBKeyRange)

    const [sc] = await store.listRoom(ROOM)
    expect(isStoredLiveEvent(sc)).toBe(true)
    expect(sc).toMatchObject({
      id: `1795880007:${ROOM}:7`,
      origin: ROOM,
      scId: 7,
      uid: 42,
      username: '观众',
      message: '加油',
      price: 50,
      priceNormalized: 50,
      timestamp: 1_795_880_007,
      timestampNormalized: 1_795_880_007_000,
      scName: '醒目留言',
      scAmount: 1,
      read: true,
      sentAt: 5,
      deleted: true,
    })
    expect(await store.count({})).toBe(2)
    expect(await store.findSuperChatIds(OTHER_ROOM, [8])).toEqual([`1795880007:${OTHER_ROOM}:8`])
  })
})

describe('isStoredLiveEvent', () => {
  test('accepts a well-formed record of each kind', () => {
    expect(isStoredLiveEvent(superChat(1))).toBe(true)
    expect(isStoredLiveEvent(superChat(1, { sentAt: 1 }))).toBe(true)
    expect(isStoredLiveEvent(gift('g'))).toBe(true)
  })

  test('rejects rows from another schema', () => {
    expect(isStoredLiveEvent(null)).toBe(false)
    expect(isStoredLiveEvent(v1Row(ROOM, 1))).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), type: 'message' })).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), timestampNormalized: '1' })).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), sentAt: undefined })).toBe(false)
  })
})
