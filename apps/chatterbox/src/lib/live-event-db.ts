import type {
  Gift,
  LotteryResult,
  LotteryStart,
  RedEnvelopeResult,
  RedEnvelopeStart,
  SuperChat,
  Toast,
} from '@laplace.live/chat-sdk'

import { isRecord } from './utils'

/** The LAPLACE Chat events the 礼物 tab records. */
export type LiveEvent = SuperChat | Gift | Toast | RedEnvelopeStart | RedEnvelopeResult | LotteryStart | LotteryResult

/** Marks that outlive B站 delivering an event again: the viewer's read and sent state, and B站's deletion. */
export interface LiveEventMarks {
  read: boolean
  /** Epoch ms of the last relay that posted at least one segment. */
  sentAt: number | null
  deleted: boolean
}

/** An event exactly as LAPLACE Chat records it, so it can be backfilled there, plus our marks. */
export type StoredLiveEvent = LiveEvent & LiveEventMarks

export type StoredSuperChat = SuperChat & LiveEventMarks

/** A 红包 or 天选 result. */
export type StoredDraw = (RedEnvelopeResult | LotteryResult) & LiveEventMarks

/** Who won a draw: 红包 sends `[uid, name, …]` tuples, without avatars. */
export function winnersOf(draw: StoredDraw): { uid: number; name: string; avatar?: string }[] {
  return draw.type === 'lottery-result'
    ? draw.list.map(winner => ({ uid: winner.uid, name: winner.uname, avatar: winner.face }))
    : draw.list.map(winner => ({ uid: winner[0], name: winner[1] }))
}

/** What the 礼物 tab files an event under; a draw's start and result share one. */
export type LiveEventKind = 'superchat' | 'gift' | 'toast' | 'red-envelope' | 'lottery'

/** Every recorded event type with its kind; storage rejects any type missing here. */
export const LIVE_EVENT_KIND: Readonly<Record<LiveEvent['type'], LiveEventKind>> = {
  superchat: 'superchat',
  gift: 'gift',
  toast: 'toast',
  'red-envelope-start': 'red-envelope',
  'red-envelope-result': 'red-envelope',
  'lottery-start': 'lottery',
  'lottery-result': 'lottery',
}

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

/** Checks the fields every kind shares; the rest is what LAPLACE Chat's parsers wrote. */
export function isStoredLiveEvent(value: unknown): value is StoredLiveEvent {
  return (
    isRecord(value) &&
    typeof value.type === 'string' &&
    Object.hasOwn(LIVE_EVENT_KIND, value.type) &&
    typeof value.id === 'string' &&
    isFiniteNumber(value.origin) &&
    isFiniteNumber(value.uid) &&
    typeof value.username === 'string' &&
    typeof value.message === 'string' &&
    isFiniteNumber(value.timestampNormalized) &&
    typeof value.read === 'boolean' &&
    (value.sentAt === null || isFiniteNumber(value.sentAt)) &&
    typeof value.deleted === 'boolean'
  )
}

/** A redelivered event keeps the viewer's marks and stays deleted once B站 deleted it. */
export function mergeCaptured(stored: StoredLiveEvent, incoming: StoredLiveEvent): StoredLiveEvent {
  return { ...incoming, read: stored.read, sentAt: stored.sentAt, deleted: stored.deleted || incoming.deleted }
}

function createEvents(db: IDBDatabase): IDBObjectStore {
  const events = db.createObjectStore(EVENTS, { keyPath: 'id' })
  events.createIndex(BY_ROOM_TIME, ['origin', 'timestampNormalized'])
  events.createIndex(BY_TIME, 'timestampNormalized')
  events.createIndex(BY_ROOM_SC, ['origin', 'scId'])
  return events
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
    uid: isFiniteNumber(uid) ? uid : 0,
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

/** Rebuild v1's store with v2's ids and indexes. */
function migrateV1(db: IDBDatabase, v1: IDBObjectStore): void {
  const rows = v1.getAll()
  rows.onsuccess = () => {
    db.deleteObjectStore(EVENTS)
    const events = createEvents(db)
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
        if (!db.objectStoreNames.contains(EVENTS)) createEvents(db)
        else if (event.oldVersion < 2 && request.transaction) migrateV1(db, request.transaction.objectStore(EVENTS))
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

  /** Run `body` in one transaction; resolves with its getter's value on commit, when every request has its result. */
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

  /** Store what `update` makes of each record by id; it gets null for a missing or malformed one, and null skips it. */
  const rewrite = (ids: readonly string[], update: (stored: StoredLiveEvent | null) => StoredLiveEvent | null) =>
    transact('readwrite', events => {
      for (const id of ids) {
        const existing = events.get(id)
        existing.onsuccess = () => {
          const value: unknown = existing.result
          const next = update(isStoredLiveEvent(value) ? value : null)
          if (next) events.put(next)
        }
      }
      return () => undefined
    })

  return {
    putCaptured: event => rewrite([event.id], stored => (stored ? mergeCaptured(stored, event) : event)),

    mark: (ids, marks) => rewrite(ids, stored => stored && { ...stored, ...marks }),

    findSuperChatIds: (roomId, scIds) =>
      transact('readonly', events => {
        const index = events.index(BY_ROOM_SC)
        const requests = scIds.map(scId => index.getAllKeys([roomId, scId]))
        return () => requests.flatMap(request => request.result.filter(key => typeof key === 'string'))
      }),

    listRoom: roomId =>
      transact('readonly', events => {
        const request = events.index(BY_ROOM_TIME).getAll(keyRange.bound([roomId, -Infinity], [roomId, Infinity]))
        return () => request.result.filter(isStoredLiveEvent)
      }),

    count: scope =>
      transact('readonly', events => {
        const { source, range } = scoped(events, scope)
        const request = source.count(range)
        return () => request.result
      }),

    purge: scope =>
      transact('readwrite', events => {
        const { source, range } = scoped(events, scope)
        const request = source.getAllKeys(range)
        request.onsuccess = () => {
          for (const key of request.result) events.delete(key)
        }
        return () => request.result.length
      }),
  }
}

let defaultStore: LiveEventStore | undefined

/** This origin's store, shared by every live.bilibili.com tab; null where IndexedDB is unavailable. */
export function getLiveEventStore(): LiveEventStore | null {
  if (typeof indexedDB === 'undefined' || typeof IDBKeyRange === 'undefined') return null
  defaultStore ??= createLiveEventStore(indexedDB, IDBKeyRange)
  return defaultStore
}
