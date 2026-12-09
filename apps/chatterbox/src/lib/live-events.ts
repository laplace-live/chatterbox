import type { Gift } from '@laplace.live/chat-sdk'
import {
  parseLotteryResult,
  parseLotteryStart,
  parseRedEnvelopeResult,
  parseRedEnvelopeStart,
  parseSendGift,
  parseSendGiftV2,
  parseSuperChat,
  parseUserToastMsgV2,
} from '@laplace.live/chat-sdk'
import { computed, effect, signal } from '@preact/signals'

import type { LiveMessageMap } from './live-messages'

import { ensureRoomId, getCsrfToken } from './api'
import {
  getLiveEventStore,
  type LiveEvent,
  type LiveEventMarks,
  type LiveEventScope,
  type LiveEventStore,
  mergeCaptured,
  type StoredLiveEvent,
  type StoredSuperChat,
} from './live-event-db'
import { onLiveMessage } from './live-messages'
import { appendLog } from './log'
import { relayText } from './relay-send'
import { cachedRoomId, giftTabAutoMarkRead } from './store'
import { isRecord } from './utils'

const LOG_LABEL = '醒目留言'
// Same-origin tabs tell each other to re-read a room after a viewer's mark or purge.
const CHANNEL_NAME = 'laplace-chatterbox:live-events'
const PEER_RELOAD_DELAY_MS = 100

/** The current room's recorded events, newest first. */
export const liveEvents = signal<StoredLiveEvent[]>([])
/** The current room's records have been read from storage. */
export const liveEventsLoaded = signal(false)
/** Bumps when a re-read from storage changes which rows the list holds, so a view can drop stale row measurements. */
export const liveEventListVersion = signal(0)
/** Why records aren't persisting (the list keeps working until reload); null while storage works. */
export const liveEventStorageError = signal<string | null>(null)
/** 醒目留言 ids being relayed right now. */
export const superChatsSending = signal<ReadonlySet<string>>(new Set())

/** How many 醒目留言 in the current room are unread. */
export const superChatUnreadCount = computed(
  () => liveEvents.value.filter(event => event.type === 'superchat' && !event.read).length
)

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** A LAPLACE Chat parser for one B站 command; a 盲盒 batch parses to several gifts. */
type Parse<M> = (msg: M, room: number, idx: number) => LiveEvent | LiveEvent[]

/** Keep only paid gifts: free (银瓜子) ones flood busy rooms, and LAPLACE Chat doesn't keep them either. */
function paidOnly<M>(parse: (msg: M, room: number, idx: number) => Gift | Gift[]): Parse<M> {
  return (msg, room, idx) =>
    [parse(msg, room, idx)].flat().filter(gift => gift.coinType === 'gold' && gift.priceNormalized > 0)
}

const parsePaidGift = paidOnly(parseSendGift)
const parsePaidGiftV2 = paidOnly(parseSendGiftV2)

/** Parse B站's message into stored records, filed under its room or else `fallbackRoomId`; none without a room. */
export function liveEventsFromMessage<M extends object>(
  msg: M,
  parse: Parse<M>,
  fallbackRoomId: number | null
): StoredLiveEvent[] {
  const room = ('roomid' in msg ? positive(msg.roomid) : null) ?? fallbackRoomId
  if (room === null) return []
  // A tab watches one room: index 0 of the rooms a LAPLACE Chat dashboard watches.
  return [parse(msg, room, 0)].flat().map(event => ({ ...event, read: false, sentAt: null, deleted: false }))
}

function newestFirst(a: StoredLiveEvent, b: StoredLiveEvent): number {
  if (b.timestampNormalized !== a.timestampNormalized) return b.timestampNormalized - a.timestampNormalized
  // Ids end in the scId as text, so `…:9` would sort after `…:10`.
  if (a.type === 'superchat' && b.type === 'superchat') return b.scId - a.scId
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

function inScope(event: StoredLiveEvent, { roomId, before }: LiveEventScope): boolean {
  return (
    (roomId === undefined || event.origin === roomId) && (before === undefined || event.timestampNormalized < before)
  )
}

/** Ids of the listed 醒目留言 among a room's `scIds`. */
function listedIds(room: number, scIds: readonly number[]): string[] {
  return liveEvents
    .peek()
    .filter(event => event.type === 'superchat' && event.origin === room && scIds.includes(event.scId))
    .map(event => event.id)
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
  if (liveEventStorageError.peek() === null) console.error('[LAPLACE Chatterbox] live event storage failed:', err)
  liveEventStorageError.value = err instanceof Error ? err.message : String(err)
}

function forgetUnsavedIn(scope: LiveEventScope): void {
  for (const event of liveEvents.peek()) {
    if (!inScope(event, scope)) continue
    unsavedIds.delete(event.id)
    unsavedMarks.delete(event.id)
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
function upsertMemory(event: StoredLiveEvent): void {
  const list = liveEvents.peek()
  const index = list.findIndex(item => item.id === event.id)
  if (index === -1) {
    liveEvents.value = [event, ...list].sort(newestFirst)
    return
  }
  const next = list.slice()
  next[index] = mergeCaptured(list[index], event)
  liveEvents.value = next
}

function markMemory(ids: readonly string[], marks: Partial<LiveEventMarks>): void {
  const wanted = new Set(ids)
  let changed = false
  const next = liveEvents.peek().map(event => {
    if (!wanted.has(event.id)) return event
    changed = true
    return { ...event, ...marks }
  })
  if (changed) liveEvents.value = next
}

async function load(room: number): Promise<void> {
  const seq = ++loadSeq
  roomId = room
  loaded = false
  let rows: StoredLiveEvent[] | null = null
  try {
    if (store) rows = await store.listRoom(room)
  } catch (err) {
    reportStorageError(err)
  }
  if (seq !== loadSeq) return
  const previous = liveEvents.peek()
  let next: StoredLiveEvent[]
  if (rows === null) {
    next = previous.slice()
  } else {
    // Storage wins wherever it has a record; memory only fills in captures and marks whose write failed.
    for (const event of rows) unsavedIds.delete(event.id)
    next = [...rows, ...previous.filter(event => unsavedIds.has(event.id))].map(event => {
      const pending = unsavedMarks.get(event.id)
      return pending ? { ...event, ...pending } : event
    })
  }
  next.sort(newestFirst)
  liveEvents.value = next
  loaded = true
  liveEventsLoaded.value = true
  if (next.length !== previous.length || next.some((event, i) => event.id !== previous[i].id)) {
    liveEventListVersion.value++
  }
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
function capture<M extends object>(msg: M, parse: Parse<M>): void {
  const events = liveEventsFromMessage(msg, parse, cachedRoomId.peek())
  if (events.length === 0) return
  queueMicrotask(() => {
    for (const event of events) {
      // A copy storage lacks may carry marks made meanwhile; storing that copy keeps them once storage recovers.
      const current = event.origin === roomId ? liveEvents.peek().find(item => item.id === event.id) : undefined
      store?.putCaptured(current ? mergeCaptured(current, event) : event).then(
        () => unsavedIds.delete(event.id),
        err => {
          unsavedIds.add(event.id)
          reportStorageError(err)
        }
      )
      if (event.origin === roomId) applyToMemory(() => upsertMemory(event))
    }
  })
}

/** Flag deleted 醒目留言 in storage; ids carry `ts`, which the deletion lacks, so look them up by `scId`. */
async function saveDeletion(room: number, scIds: readonly number[]): Promise<void> {
  let stored: string[] = []
  try {
    if (store) stored = await store.findSuperChatIds(room, scIds)
  } catch (err) {
    reportStorageError(err)
  }
  const ids = new Set([...stored, ...listedIds(room, scIds)])
  if (ids.size > 0) await saveMarks([...ids], { deleted: true })
}

function captureSuperChatDelete(msg: LiveMessageMap['SUPER_CHAT_MESSAGE_DELETE']): void {
  const room = positive(msg.roomid) ?? cachedRoomId.peek()
  if (room === null) return
  const scIds = msg.data.ids.filter(scId => typeof scId === 'number')
  if (scIds.length === 0) return
  queueMicrotask(() => {
    void saveDeletion(room, scIds)
    if (room === roomId) applyToMemory(() => markMemory(listedIds(room, scIds), { deleted: true }))
  })
}

/** Set this viewer's marks on events of the current room, here, in storage and in other tabs. */
export function markLiveEvents(ids: readonly string[], marks: Partial<LiveEventMarks>): void {
  if (ids.length === 0) return
  markMemory(ids, marks)
  if (!loaded) pendingOps.push(() => markMemory(ids, marks))
  const room = roomId
  void saveMarks(ids, marks).then(saved => {
    if (saved) notifyPeers(room)
  })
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
        markLiveEvents([sc.id], { sentAt: Date.now() })
      },
    })
    const alreadyRead = liveEvents.peek().find(event => event.id === sc.id)?.read
    if (result.status === 'sent' && giftTabAutoMarkRead.peek() && !alreadyRead) markLiveEvents([sc.id], { read: true })
    if (result.total === 0 && result.error) appendLog(`⚠️ ${LOG_LABEL}未发送：${result.error}`)
  } catch (err) {
    appendLog(`🔴 ${LOG_LABEL}发送出错：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    setSending(sc.id, false)
  }
}

/** How many stored events `scope` covers. */
export async function countLiveEvents(scope: LiveEventScope): Promise<number> {
  if (!store) return liveEvents.peek().filter(event => inScope(event, scope)).length
  const unsaved = await unsavedIn(store, scope)
  return (await store.count(scope)) + unsaved.length
}

/** In-memory events in `scope` that storage still lacks, which storage's own counts miss. */
async function unsavedIn(from: LiveEventStore, scope: LiveEventScope): Promise<StoredLiveEvent[]> {
  if (unsavedIds.size === 0 || roomId === null) return []
  // Another tab may have saved some since this one failed to, and storage counts those already.
  for (const event of await from.listRoom(roomId)) unsavedIds.delete(event.id)
  return liveEvents.peek().filter(event => unsavedIds.has(event.id) && inScope(event, scope))
}

/** Delete stored events in `scope` from every tab; resolves with how many went. */
export async function purgeLiveEvents(scope: LiveEventScope): Promise<number> {
  let removed: number
  if (store) {
    const unsaved = (await unsavedIn(store, scope)).length
    removed = (await store.purge(scope)) + unsaved
    forgetUnsavedIn(scope)
    if (roomId !== null) await load(roomId)
    notifyPeers(scope.roomId ?? null, scope)
  } else {
    const kept = liveEvents.peek().filter(event => !inScope(event, scope))
    removed = liveEvents.peek().length - kept.length
    liveEvents.value = kept
  }
  appendLog(`🧹 已删除 ${removed} 条礼物记录`)
  return removed
}

/** Record this room's paid events as B站 parses them and keep {@link liveEvents} on the current room. */
export function startLiveEvents(): void {
  if (started) return
  started = true
  store = getLiveEventStore()
  if (!store) liveEventStorageError.value = '当前环境不支持 IndexedDB'
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL_NAME)
    channel.onmessage = onPeerMessage
  }
  disposers.push(
    onLiveMessage('SUPER_CHAT_MESSAGE', msg => capture(msg, parseSuperChat)),
    onLiveMessage('SUPER_CHAT_MESSAGE_DELETE', captureSuperChatDelete),
    onLiveMessage('SEND_GIFT', msg => capture(msg, parsePaidGift)),
    // How B站 sends most gifts now: protobuf, with a 盲盒 batch in one message.
    onLiveMessage('SEND_GIFT_V2', msg => capture(msg, parsePaidGiftV2)),
    onLiveMessage('USER_TOAST_MSG_V2', msg => capture(msg, parseUserToastMsgV2)),
    onLiveMessage('POPULARITY_RED_POCKET_V2_START', msg => capture(msg, parseRedEnvelopeStart)),
    onLiveMessage('POPULARITY_RED_POCKET_V2_WINNER_LIST', msg => capture(msg, parseRedEnvelopeResult)),
    onLiveMessage('ANCHOR_LOT_START', msg => capture(msg, parseLotteryStart)),
    onLiveMessage('ANCHOR_LOT_AWARD', msg => capture(msg, parseLotteryResult)),
    effect(() => {
      const room = cachedRoomId.value
      if (room === null || room === roomId) return
      liveEvents.value = []
      liveEventsLoaded.value = false
      pendingOps = []
      unsavedIds.clear()
      unsavedMarks.clear()
      void load(room)
    })
  )
}

export function stopLiveEvents(): void {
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
  liveEvents.value = []
  liveEventsLoaded.value = false
}
