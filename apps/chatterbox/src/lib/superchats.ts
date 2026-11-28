import { computed, effect, signal } from '@preact/signals'

import type { LiveMessageMap } from './live-messages'

import { ensureRoomId, getCsrfToken } from './api'
import {
  getLiveEventStore,
  type LiveEventMarks,
  type LiveEventScope,
  type LiveEventStore,
  mergeCaptured,
  type StoredSuperChat,
} from './live-event-db'
import { onLiveMessage } from './live-messages'
import { appendLog } from './log'
import { relayText } from './relay-send'
import { cachedRoomId } from './store'
import { isRecord, readPath } from './utils'

const LOG_LABEL = '醒目留言'
// Same-origin tabs tell each other to re-read a room after a viewer's mark or purge.
const CHANNEL_NAME = 'laplace-chatterbox:live-events'
const PEER_RELOAD_DELAY_MS = 100

/** The current room's 醒目留言, newest first. */
export const superChats = signal<StoredSuperChat[]>([])
/** The current room's records have been read from storage. */
export const superChatsLoaded = signal(false)
/** Bumps when a re-read from storage changes which rows the list holds, so a view can drop stale row measurements. */
export const superChatListVersion = signal(0)
/** Why records aren't persisting (the list keeps working until reload); null while storage works. */
export const superChatStorageError = signal<string | null>(null)
/** Ids being relayed right now. */
export const superChatsSending = signal<ReadonlySet<string>>(new Set())

/** Unread 醒目留言 in the current room, newest first. */
export const unreadSuperChats = computed(() => superChats.value.filter(sc => !sc.read))
/** How many 醒目留言 in the current room are unread. */
export const superChatUnreadCount = computed(() => unreadSuperChats.value.length)

function superChatId(roomId: number, scId: number): string {
  return `superchat:${roomId}:${scId}`
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

type SuperChatMessage = LiveMessageMap['SUPER_CHAT_MESSAGE']

/** The parts of a `SUPER_CHAT_MESSAGE` the list keeps; the uname is read defensively. */
type SuperChatPayload = Pick<SuperChatMessage, 'roomid' | 'send_time'> & {
  data: Pick<SuperChatMessage['data'], 'id' | 'uid' | 'message' | 'price' | 'start_time' | 'ts'>
}

/** Map B站's message to a stored record; null when there's no room to file it under. */
export function superChatFromMessage(msg: SuperChatPayload, fallbackRoomId: number | null): StoredSuperChat | null {
  const roomId = positive(msg.roomid) ?? fallbackRoomId
  if (roomId === null) return null
  const { data } = msg
  const uname = readPath(data, 'user_info', 'uname')
  const startSeconds = positive(data.start_time) ?? positive(data.ts)
  return {
    id: superChatId(roomId, data.id),
    type: 'superchat',
    roomId,
    scId: data.id,
    uid: positive(data.uid) ?? 0,
    uname: typeof uname === 'string' ? uname : '',
    message: typeof data.message === 'string' ? data.message : '',
    price: positive(data.price) ?? 0,
    // `send_time` is in ms; `start_time` and `ts` are seconds.
    timestamp: positive(msg.send_time) ?? (startSeconds === null ? Date.now() : startSeconds * 1000),
    read: false,
    sentAt: null,
    deleted: false,
  }
}

function newestFirst(a: StoredSuperChat, b: StoredSuperChat): number {
  return b.timestamp - a.timestamp || b.scId - a.scId
}

function inScope(sc: StoredSuperChat, { roomId, before }: LiveEventScope): boolean {
  return (roomId === undefined || sc.roomId === roomId) && (before === undefined || sc.timestamp < before)
}

let started = false
let store: LiveEventStore | null = null
let roomId: number | null = null
let loaded = false
let loadSeq = 0
// Memory changes that land while a load is reading storage, replayed onto what it read.
let pendingOps: (() => void)[] = []
let channel: BroadcastChannel | null = null
let peerReloadTimer: ReturnType<typeof setTimeout> | null = null
const disposers: (() => void)[] = []
// Captured records storage lacks because their write failed; re-reads keep these from memory until storage has
// them or a purge, here or in another tab, covers them.
const unsavedIds = new Set<string>()
// Marks whose write failed, by record id; re-reads lay them over storage until a later write saves each field.
const unsavedMarks = new Map<string, Partial<LiveEventMarks>>()
const MARK_FIELDS = ['read', 'sentAt', 'deleted'] as const

function reportStorageError(err: unknown): void {
  if (superChatStorageError.peek() === null) console.error('[LAPLACE Chatterbox] superchat storage failed:', err)
  superChatStorageError.value = err instanceof Error ? err.message : String(err)
}

function forgetUnsavedIn(scope: LiveEventScope): void {
  for (const sc of superChats.peek()) {
    if (!inScope(sc, scope)) continue
    unsavedIds.delete(sc.id)
    unsavedMarks.delete(sc.id)
  }
}

/** Write marks to storage; a failed write keeps them for re-reads, a successful one retires the fields it saved. */
function saveMarks(ids: readonly string[], marks: Partial<LiveEventMarks>): Promise<boolean> {
  if (!store) return Promise.resolve(false)
  return store.mark(ids, marks).then(
    () => {
      for (const id of ids) {
        const pending = unsavedMarks.get(id)
        if (!pending) continue
        for (const field of MARK_FIELDS) if (field in marks) delete pending[field]
        if (Object.keys(pending).length === 0) unsavedMarks.delete(id)
      }
      return true
    },
    err => {
      for (const id of ids) unsavedMarks.set(id, { ...unsavedMarks.get(id), ...marks })
      reportStorageError(err)
      return false
    }
  )
}

function applyToMemory(op: () => void): void {
  if (loaded) op()
  else pendingOps.push(op)
}

/** Add or refresh one record in the list; an existing row keeps this tab's marks. */
function upsertMemory(event: StoredSuperChat): void {
  const list = superChats.peek()
  const index = list.findIndex(sc => sc.id === event.id)
  if (index === -1) {
    superChats.value = [event, ...list].sort(newestFirst)
    return
  }
  const next = list.slice()
  next[index] = mergeCaptured(list[index], event)
  superChats.value = next
}

function markMemory(ids: readonly string[], marks: Partial<LiveEventMarks>): void {
  const wanted = new Set(ids)
  let changed = false
  const next = superChats.peek().map(sc => {
    if (!wanted.has(sc.id)) return sc
    changed = true
    return { ...sc, ...marks }
  })
  if (changed) superChats.value = next
}

async function load(room: number): Promise<void> {
  const seq = ++loadSeq
  roomId = room
  loaded = false
  let rows: StoredSuperChat[] | null = null
  try {
    if (store) rows = await store.listRoom(room)
  } catch (err) {
    reportStorageError(err)
  }
  if (seq !== loadSeq) return
  const previous = superChats.peek()
  let next: StoredSuperChat[]
  if (rows === null) {
    next = previous.slice()
  } else {
    // Storage wins wherever it has a record; memory only fills in captures and marks whose write failed.
    for (const sc of rows) unsavedIds.delete(sc.id)
    next = [...rows, ...previous.filter(sc => unsavedIds.has(sc.id))].map(sc => {
      const pending = unsavedMarks.get(sc.id)
      return pending ? { ...sc, ...pending } : sc
    })
  }
  next.sort(newestFirst)
  superChats.value = next
  loaded = true
  superChatsLoaded.value = true
  if (next.length !== previous.length || next.some((sc, i) => sc.id !== previous[i].id)) superChatListVersion.value++
  for (const op of pendingOps.splice(0)) op()
}

/** Tell other tabs to re-read `room` (null: every room), passing a purge's scope so they drop unsaved rows too. */
function notifyPeers(room: number | null, purged?: LiveEventScope): void {
  channel?.postMessage({ roomId: room, purged })
}

function readScope(value: unknown): LiveEventScope | null {
  if (!isRecord(value)) return null
  const { roomId, before } = value
  if (roomId !== undefined && typeof roomId !== 'number') return null
  if (before !== undefined && typeof before !== 'number') return null
  return { roomId, before }
}

function onPeerMessage(event: MessageEvent): void {
  const data: unknown = event.data
  if (!isRecord(data) || roomId === null) return
  if (data.roomId !== null && data.roomId !== roomId) return
  const purged = readScope(data.purged)
  if (purged) forgetUnsavedIn(purged)
  const room = roomId
  if (peerReloadTimer) clearTimeout(peerReloadTimer)
  peerReloadTimer = setTimeout(() => {
    peerReloadTimer = null
    if (roomId === room) void load(room)
  }, PEER_RELOAD_DELAY_MS)
}

// Runs inside B站's JSON.parse: read the payload now (B站 renders the same object), defer the rest.
function captureSuperChat(msg: SuperChatMessage): void {
  const event = superChatFromMessage(msg, cachedRoomId.peek())
  if (!event) return
  queueMicrotask(() => {
    // A copy storage lacks may carry marks made meanwhile; storing that copy keeps them once storage recovers.
    const current = event.roomId === roomId ? superChats.peek().find(sc => sc.id === event.id) : undefined
    store?.putCaptured(current ? mergeCaptured(current, event) : event).then(
      () => unsavedIds.delete(event.id),
      err => {
        unsavedIds.add(event.id)
        reportStorageError(err)
      }
    )
    if (event.roomId === roomId) applyToMemory(() => upsertMemory(event))
  })
}

function captureSuperChatDelete(msg: LiveMessageMap['SUPER_CHAT_MESSAGE_DELETE']): void {
  const room = positive(msg.roomid) ?? cachedRoomId.peek()
  if (room === null) return
  const ids = msg.data.ids.flatMap(scId => (typeof scId === 'number' ? [superChatId(room, scId)] : []))
  if (ids.length === 0) return
  queueMicrotask(() => {
    void saveMarks(ids, { deleted: true })
    if (room === roomId) applyToMemory(() => markMemory(ids, { deleted: true }))
  })
}

/** Set this viewer's marks on 醒目留言 of the current room, here, in storage and in other tabs. */
export function markSuperChats(ids: readonly string[], marks: Partial<LiveEventMarks>): void {
  if (ids.length === 0) return
  markMemory(ids, marks)
  if (!loaded) pendingOps.push(() => markMemory(ids, marks))
  const room = roomId
  void saveMarks(ids, marks).then(saved => {
    if (saved) notifyPeers(room)
  })
}

export function toggleSuperChatRead(id: string): void {
  const sc = superChats.peek().find(item => item.id === id)
  if (sc) markSuperChats([id], { read: !sc.read })
}

function setSending(id: string, sending: boolean): void {
  const next = new Set(superChatsSending.peek())
  if (sending) next.add(id)
  else next.delete(id)
  superChatsSending.value = next
}

/** Send a 醒目留言's text as 【】-wrapped danmaku (split when long), marking it sent as soon as anything posts. */
export async function relaySuperChat(sc: StoredSuperChat): Promise<void> {
  if (superChatsSending.peek().has(sc.id)) return
  const csrfToken = getCsrfToken()
  if (!csrfToken) {
    appendLog('❌ 未找到登录信息，请先登录 Bilibili')
    return
  }
  setSending(sc.id, true)
  let marked = false
  try {
    const room = await ensureRoomId()
    const result = await relayText(sc.message, {
      roomId: room,
      csrfToken,
      label: LOG_LABEL,
      source: 'superchat',
      wrapBrackets: true,
      // Right away, so a page closed mid-relay can't offer it again as unsent.
      onPosted: () => {
        if (marked) return
        marked = true
        markSuperChats([sc.id], { sentAt: Date.now() })
      },
    })
    if (result.total === 0 && result.error) appendLog(`⚠️ ${LOG_LABEL}未发送：${result.error}`)
  } catch (err) {
    appendLog(`🔴 ${LOG_LABEL}发送出错：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    setSending(sc.id, false)
  }
}

/** How many stored 醒目留言 `scope` covers. */
export async function countSuperChats(scope: LiveEventScope): Promise<number> {
  if (!store) return superChats.peek().filter(sc => inScope(sc, scope)).length
  const unsaved = await unsavedIn(store, scope)
  return (await store.count(scope)) + unsaved.length
}

/** In-memory 醒目留言 in `scope` that storage still lacks, which storage's own counts miss. */
async function unsavedIn(from: LiveEventStore, scope: LiveEventScope): Promise<StoredSuperChat[]> {
  if (unsavedIds.size === 0 || roomId === null) return []
  // Another tab may have saved some since this one failed to, and storage counts those already.
  for (const sc of await from.listRoom(roomId)) unsavedIds.delete(sc.id)
  return superChats.peek().filter(sc => unsavedIds.has(sc.id) && inScope(sc, scope))
}

/** Delete stored 醒目留言 in `scope` from every tab; resolves with how many went. */
export async function purgeSuperChats(scope: LiveEventScope): Promise<number> {
  let removed: number
  if (store) {
    const unsaved = (await unsavedIn(store, scope)).length
    removed = (await store.purge(scope)) + unsaved
    forgetUnsavedIn(scope)
    if (roomId !== null) await load(roomId)
    notifyPeers(scope.roomId ?? null, scope)
  } else {
    const kept = superChats.peek().filter(sc => !inScope(sc, scope))
    removed = superChats.peek().length - kept.length
    superChats.value = kept
  }
  appendLog(`🧹 已删除 ${removed} 条醒目留言记录`)
  return removed
}

/** Record this room's 醒目留言 as B站 parses them and keep {@link superChats} on the current room. */
export function startSuperChats(): void {
  if (started) return
  started = true
  store = getLiveEventStore()
  if (!store) superChatStorageError.value = '当前环境不支持 IndexedDB'
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL_NAME)
    channel.onmessage = onPeerMessage
  }
  disposers.push(
    onLiveMessage('SUPER_CHAT_MESSAGE', captureSuperChat),
    onLiveMessage('SUPER_CHAT_MESSAGE_DELETE', captureSuperChatDelete),
    effect(() => {
      const room = cachedRoomId.value
      if (room === null || room === roomId) return
      superChats.value = []
      superChatsLoaded.value = false
      pendingOps = []
      unsavedIds.clear()
      unsavedMarks.clear()
      void load(room)
    })
  )
}

export function stopSuperChats(): void {
  if (!started) return
  started = false
  for (const dispose of disposers.splice(0)) dispose()
  channel?.close()
  channel = null
  if (peerReloadTimer) clearTimeout(peerReloadTimer)
  peerReloadTimer = null
  loadSeq++
  roomId = null
  loaded = false
  pendingOps = []
  unsavedIds.clear()
  unsavedMarks.clear()
  superChats.value = []
  superChatsLoaded.value = false
}
