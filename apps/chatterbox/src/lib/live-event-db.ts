import { isRecord } from './utils'

/** A 醒目留言 as the 礼物 tab keeps it; only what the list shows and acts on. */
export interface StoredSuperChat {
  /** `superchat:<roomId>:<scId>`. */
  id: string
  type: 'superchat'
  roomId: number
  scId: number
  uid: number
  uname: string
  message: string
  /** CNY. */
  price: number
  /** Epoch ms B站 sent it. */
  timestamp: number
  read: boolean
  /** Epoch ms of the last relay that posted at least one segment. */
  sentAt: number | null
  /** B站 took it down (`SUPER_CHAT_MESSAGE_DELETE`). */
  deleted: boolean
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
  /** Store a captured event, keeping the marks of a copy already stored; resolves with what was stored. */
  putCaptured: (event: StoredLiveEvent) => Promise<StoredLiveEvent>
  /** Apply `marks` to the events still stored, so a purged one stays gone. */
  mark: (ids: readonly string[], marks: Partial<LiveEventMarks>) => Promise<void>
  /** A room's events, oldest first. */
  listRoom: (roomId: number) => Promise<StoredLiveEvent[]>
  /** How many events `scope` covers. */
  count: (scope: LiveEventScope) => Promise<number>
  /** Delete the events in `scope`; resolves with how many went. */
  purge: (scope: LiveEventScope) => Promise<number>
}

const DB_NAME = 'laplace-chatterbox'
const DB_VERSION = 1
const EVENTS = 'events'
const BY_ROOM_TIME = 'roomId_timestamp'
const BY_TIME = 'timestamp'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isStoredLiveEvent(value: unknown): value is StoredLiveEvent {
  if (!isRecord(value) || value.type !== 'superchat') return false
  return (
    typeof value.id === 'string' &&
    isFiniteNumber(value.roomId) &&
    isFiniteNumber(value.scId) &&
    isFiniteNumber(value.uid) &&
    typeof value.uname === 'string' &&
    typeof value.message === 'string' &&
    isFiniteNumber(value.price) &&
    isFiniteNumber(value.timestamp) &&
    typeof value.read === 'boolean' &&
    (value.sentAt === null || isFiniteNumber(value.sentAt)) &&
    typeof value.deleted === 'boolean'
  )
}

/** A redelivered event keeps the viewer's marks and stays deleted once B站 deleted it. */
function mergeCaptured(stored: StoredLiveEvent, incoming: StoredLiveEvent): StoredLiveEvent {
  return { ...incoming, read: stored.read, sentAt: stored.sentAt, deleted: stored.deleted || incoming.deleted }
}

/** IndexedDB-backed {@link LiveEventStore}; `name` lets tests open isolated databases. */
export function createLiveEventStore(
  factory: IDBFactory,
  keyRange: Pick<typeof IDBKeyRange, 'bound' | 'upperBound'>,
  name = DB_NAME
): LiveEventStore {
  let opening: Promise<IDBDatabase> | null = null

  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (db.objectStoreNames.contains(EVENTS)) return
        const events = db.createObjectStore(EVENTS, { keyPath: 'id' })
        events.createIndex(BY_ROOM_TIME, ['roomId', 'timestamp'])
        events.createIndex(BY_TIME, 'timestamp')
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
        let stored = event
        const existing = events.get(event.id)
        existing.onsuccess = () => {
          const value: unknown = existing.result
          if (isStoredLiveEvent(value)) stored = mergeCaptured(value, event)
          events.put(stored)
        }
        return () => stored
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
        const request = source.openCursor(range)
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          cursor.delete()
          deleted++
          cursor.continue()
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
