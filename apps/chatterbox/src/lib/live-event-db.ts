import type { SuperChat } from '@laplace.live/chat-sdk'

import { isRecord } from './utils'

/** A 醒目留言 exactly as LAPLACE Chat records it, so it can be backfilled there, plus our relay mark. */
export type StoredSuperChat = SuperChat & {
  /** Epoch ms of the last relay that posted at least one segment. */
  sentAt: number | null
}

/** Every stored event kind; gifts and 大航海 toasts join this union later. */
export type StoredLiveEvent = StoredSuperChat

/** Marks that outlive B站 delivering an event again: the viewer's read and sent state, and B站's deletion. */
export type LiveEventMarks = Pick<StoredLiveEvent, 'read' | 'sentAt' | 'deleted'>

/** Events a purge or count covers. */
export interface LiveEventScope {
  /** One room; omit for every room. */
  roomId?: number
  /** Only events sent before this epoch ms; omit for any age. */
  before?: number
}

export interface LiveEventStore {
  /** Store a captured event, keeping the marks of a copy already stored. */
  putCaptured: (event: StoredLiveEvent) => Promise<void>
  /** Apply `marks` to the events still stored, so a purged one stays gone. */
  mark: (ids: readonly string[], marks: Partial<LiveEventMarks>) => Promise<void>
  /** Ids of a room's stored 醒目留言 with these `scIds`. */
  findSuperChatIds: (roomId: number, scIds: readonly number[]) => Promise<string[]>
  /** A room's events, oldest first. */
  listRoom: (roomId: number) => Promise<StoredLiveEvent[]>
  /** How many events `scope` covers. */
  count: (scope: LiveEventScope) => Promise<number>
  /** Delete the events in `scope`; resolves with how many went. */
  purge: (scope: LiveEventScope) => Promise<number>
}

const DB_NAME = 'laplace-chatterbox'
const DB_VERSION = 2
const EVENTS = 'events'
const BY_ROOM_TIME = 'origin_timestampNormalized'
const BY_TIME = 'timestampNormalized'
const BY_ROOM_SC = 'origin_scId'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isStoredLiveEvent(value: unknown): value is StoredLiveEvent {
  if (!isRecord(value) || value.type !== 'superchat') return false
  return (
    typeof value.id === 'string' &&
    isFiniteNumber(value.origin) &&
    isFiniteNumber(value.scId) &&
    isFiniteNumber(value.uid) &&
    typeof value.username === 'string' &&
    typeof value.message === 'string' &&
    isFiniteNumber(value.price) &&
    isFiniteNumber(value.priceNormalized) &&
    isFiniteNumber(value.timestamp) &&
    isFiniteNumber(value.timestampNormalized) &&
    isRecord(value.medal) &&
    typeof value.read === 'boolean' &&
    (value.sentAt === null || isFiniteNumber(value.sentAt)) &&
    typeof value.deleted === 'boolean'
  )
}

/** A redelivered event keeps the viewer's marks and stays deleted once B站 deleted it. */
export function mergeCaptured(stored: StoredLiveEvent, incoming: StoredLiveEvent): StoredLiveEvent {
  return { ...incoming, read: stored.read, sentAt: stored.sentAt, deleted: stored.deleted || incoming.deleted }
}

function addIndexes(events: IDBObjectStore): void {
  events.createIndex(BY_ROOM_TIME, ['origin', 'timestampNormalized'])
  events.createIndex(BY_TIME, 'timestampNormalized')
  events.createIndex(BY_ROOM_SC, ['origin', 'scId'])
}

/** A v1 row (trimmed, keyed `superchat:<room>:<scId>`) as a LAPLACE Chat record with its marks; null if malformed. */
function superChatFromV1(row: unknown): StoredSuperChat | null {
  if (!isRecord(row) || row.type !== 'superchat') return null
  const { roomId, scId, uid, uname, message, price, timestamp, read, sentAt, deleted } = row
  if (!isFiniteNumber(roomId) || !isFiniteNumber(scId) || !isFiniteNumber(timestamp)) return null
  // v1 timed rows by `send_time` (ms), so the id can be a second off the `ts`-based one LAPLACE Chat derives.
  const ts = Math.floor(timestamp / 1000)
  const cny = isFiniteNumber(price) ? price : 0
  // v1 kept only these fields; the rest stay empty, except the name and count B站 sends with every 醒目留言.
  return {
    type: 'superchat',
    id: `${ts}:${roomId}:${scId}`,
    origin: roomId,
    originIdx: 0,
    uid: isFiniteNumber(uid) && uid > 0 ? uid : 0,
    username: typeof uname === 'string' ? uname : '',
    avatar: '',
    avatarFrame: '',
    message: typeof message === 'string' ? message : '',
    messageColor: '',
    messageTrans: '',
    transMark: 0,
    isAudited: 0,
    price: cny,
    priceNormalized: cny,
    token: '',
    rate: 0,
    duration: 0,
    timestamp: ts,
    timestampNormalized: ts * 1000,
    guardType: 0,
    guardBackground: '',
    scId,
    scName: '醒目留言',
    scAmount: 1,
    medal: { level: 0, name: '', room: 0, uid: 0, guardType: 0, lightened: 0, type: 0 },
    read: read === true,
    sentAt: isFiniteNumber(sentAt) ? sentAt : null,
    deleted: deleted === true,
  }
}

/** Re-key and re-index v1's rows in place. */
function migrateV1(events: IDBObjectStore): void {
  for (const name of Array.from(events.indexNames)) events.deleteIndex(name)
  addIndexes(events)
  const rows = events.getAll()
  rows.onsuccess = () => {
    events.clear()
    for (const row of rows.result) {
      const event = superChatFromV1(row)
      if (event) events.put(event)
    }
  }
}

/** IndexedDB-backed {@link LiveEventStore}. */
export function createLiveEventStore(
  factory: IDBFactory,
  keyRange: Pick<typeof IDBKeyRange, 'bound' | 'upperBound'>
): LiveEventStore {
  let opening: Promise<IDBDatabase> | null = null

  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = event => {
        const db = request.result
        if (!db.objectStoreNames.contains(EVENTS)) addIndexes(db.createObjectStore(EVENTS, { keyPath: 'id' }))
        else if (event.oldVersion < 2 && request.transaction) migrateV1(request.transaction.objectStore(EVENTS))
      }
      request.onsuccess = () => {
        const db = request.result
        // A tab running a newer schema is upgrading: step aside and reopen on next use.
        db.onversionchange = () => {
          db.close()
          opening = null
        }
        resolve(db)
      }
      request.onerror = () => {
        opening = null
        reject(request.error)
      }
    })
    return opening
  }

  /** Run `body` in one transaction; resolves with its result getter once the transaction commits. */
  const transact = async <T>(mode: IDBTransactionMode, body: (events: IDBObjectStore) => () => T): Promise<T> => {
    const db = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(EVENTS, mode)
      const result = body(tx.objectStore(EVENTS))
      tx.oncomplete = () => resolve(result())
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'))
    })
  }

  // Strictly older than `before`, matching the purge wording ("早于").
  const scoped = (events: IDBObjectStore, { roomId, before }: LiveEventScope) => {
    if (roomId !== undefined) {
      return {
        source: events.index(BY_ROOM_TIME),
        range: keyRange.bound([roomId, -Infinity], [roomId, before ?? Infinity], false, before !== undefined),
      }
    }
    if (before !== undefined) return { source: events.index(BY_TIME), range: keyRange.upperBound(before, true) }
    return { source: events, range: undefined }
  }

  return {
    putCaptured: event =>
      transact('readwrite', events => {
        const existing = events.get(event.id)
        existing.onsuccess = () => {
          const value: unknown = existing.result
          events.put(isStoredLiveEvent(value) ? mergeCaptured(value, event) : event)
        }
        return () => undefined
      }),

    mark: (ids, marks) =>
      transact('readwrite', events => {
        for (const id of ids) {
          const existing = events.get(id)
          existing.onsuccess = () => {
            const value: unknown = existing.result
            if (isStoredLiveEvent(value)) events.put({ ...value, ...marks })
          }
        }
        return () => undefined
      }),

    findSuperChatIds: (roomId, scIds) =>
      transact('readonly', events => {
        const ids: string[] = []
        const index = events.index(BY_ROOM_SC)
        for (const scId of scIds) {
          const request = index.getAllKeys([roomId, scId])
          request.onsuccess = () => {
            for (const key of request.result) if (typeof key === 'string') ids.push(key)
          }
        }
        return () => ids
      }),

    listRoom: roomId =>
      transact('readonly', events => {
        let rows: unknown[] = []
        const request = events.index(BY_ROOM_TIME).getAll(keyRange.bound([roomId, -Infinity], [roomId, Infinity]))
        request.onsuccess = () => {
          rows = request.result
        }
        return () => rows.filter(isStoredLiveEvent)
      }),

    count: scope =>
      transact('readonly', events => {
        let total = 0
        const { source, range } = scoped(events, scope)
        const request = source.count(range)
        request.onsuccess = () => {
          total = request.result
        }
        return () => total
      }),

    purge: scope =>
      transact('readwrite', events => {
        let deleted = 0
        const { source, range } = scoped(events, scope)
        const request = source.getAllKeys(range)
        request.onsuccess = () => {
          deleted = request.result.length
          for (const key of request.result) events.delete(key)
        }
        return () => deleted
      }),
  }
}

let defaultStore: LiveEventStore | null | undefined

/** This origin's store, shared by every live.bilibili.com tab; null where IndexedDB is unavailable. */
export function getLiveEventStore(): LiveEventStore | null {
  if (defaultStore === undefined) {
    defaultStore =
      typeof indexedDB === 'undefined' || typeof IDBKeyRange === 'undefined'
        ? null
        : createLiveEventStore(indexedDB, IDBKeyRange)
  }
  return defaultStore
}
