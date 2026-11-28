import { describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

import { createLiveEventStore, isStoredLiveEvent, type StoredSuperChat } from './live-event-db'

const ROOM = 1001
const OTHER_ROOM = 2002

function superChat(scId: number, overrides: Partial<StoredSuperChat> = {}): StoredSuperChat {
  const roomId = overrides.roomId ?? ROOM
  return {
    id: `superchat:${roomId}:${scId}`,
    type: 'superchat',
    roomId,
    scId,
    uid: 42,
    uname: '观众',
    message: `第 ${scId} 条`,
    price: 30,
    timestamp: scId * 1000,
    read: false,
    sentAt: null,
    deleted: false,
    ...overrides,
  }
}

const newStore = () => createLiveEventStore(new IDBFactory(), IDBKeyRange)

describe('createLiveEventStore', () => {
  test('lists only the asked room, oldest first', async () => {
    const store = newStore()
    await store.putCaptured(superChat(3))
    await store.putCaptured(superChat(1))
    await store.putCaptured(superChat(2, { roomId: OTHER_ROOM }))
    await store.putCaptured(superChat(2))
    expect((await store.listRoom(ROOM)).map(sc => sc.scId)).toEqual([1, 2, 3])
    expect((await store.listRoom(OTHER_ROOM)).map(sc => sc.scId)).toEqual([2])
  })

  test('a redelivered event keeps the viewer’s marks and B站’s deletion', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.mark(['superchat:1001:1'], { read: true, sentAt: 5, deleted: true })
    const stored = await store.putCaptured(superChat(1, { message: '更新后的内容' }))
    expect(stored).toMatchObject({ message: '更新后的内容', read: true, sentAt: 5, deleted: true })
    expect(await store.listRoom(ROOM)).toEqual([stored])
  })

  test('marks never bring back a purged event', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.purge({ roomId: ROOM })
    await store.mark(['superchat:1001:1'], { read: true })
    expect(await store.listRoom(ROOM)).toEqual([])
  })

  test('counts and purges one room, optionally only events older than a cutoff', async () => {
    const store = newStore()
    for (const scId of [1, 2, 3]) await store.putCaptured(superChat(scId))
    await store.putCaptured(superChat(1, { roomId: OTHER_ROOM }))

    expect(await store.count({ roomId: ROOM })).toBe(3)
    // Strictly older: the event sent exactly at the cutoff stays.
    expect(await store.count({ roomId: ROOM, before: 2000 })).toBe(1)
    expect(await store.purge({ roomId: ROOM, before: 2000 })).toBe(1)
    expect((await store.listRoom(ROOM)).map(sc => sc.scId)).toEqual([2, 3])
    expect(await store.listRoom(OTHER_ROOM)).toHaveLength(1)

    expect(await store.purge({ roomId: ROOM })).toBe(2)
    expect(await store.listRoom(ROOM)).toEqual([])
    expect(await store.listRoom(OTHER_ROOM)).toHaveLength(1)
  })

  test('purges every room by age or entirely', async () => {
    const store = newStore()
    await store.putCaptured(superChat(1))
    await store.putCaptured(superChat(5, { roomId: OTHER_ROOM }))
    expect(await store.count({ before: 3000 })).toBe(1)
    expect(await store.purge({ before: 3000 })).toBe(1)
    expect(await store.count({})).toBe(1)
    expect(await store.purge({})).toBe(1)
    expect(await store.count({})).toBe(0)
  })

  test('stores opened on separate databases stay apart', async () => {
    const factory = new IDBFactory()
    const a = createLiveEventStore(factory, IDBKeyRange, 'a')
    const b = createLiveEventStore(factory, IDBKeyRange, 'b')
    await a.putCaptured(superChat(1))
    expect(await b.listRoom(ROOM)).toEqual([])
  })
})

describe('isStoredLiveEvent', () => {
  test('accepts a well-formed record', () => {
    expect(isStoredLiveEvent(superChat(1))).toBe(true)
    expect(isStoredLiveEvent(superChat(1, { sentAt: 1 }))).toBe(true)
  })

  test('rejects rows from another schema', () => {
    expect(isStoredLiveEvent(null)).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), type: 'gift' })).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), price: '30' })).toBe(false)
    expect(isStoredLiveEvent({ ...superChat(1), sentAt: undefined })).toBe(false)
  })
})
