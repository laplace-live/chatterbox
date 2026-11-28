/**
 * Viewer danmaku for the room. Data comes from the danmaku socket via the JSON.parse tap; chat rows
 * (one shared MutationObserver on `.chat-items`) carry UI injection and, if the tap goes blind, the data.
 */

import type { LiveMessageMap } from './live-messages'

import { onLiveMessage } from './live-messages'
import { isRecord, readPath } from './utils'

/** A viewer danmaku, from the socket or a chat row. */
export interface DanmakuEvent {
  /** Message text; for an emote danmaku, the emote's display name. */
  text: string
  /** Sender username, if known. */
  uname: string | null
  /** Sender uid, if known. */
  uid: string | null
  /** An `@` reply to another viewer. */
  isReply: boolean
  /** Reply target's username, if known. */
  replyUname: string | null
  /** An emote danmaku (dm_type 1), whose `text` is only the emote's display name. */
  isEmote: boolean
  /** `emoticon_unique` of an emote danmaku, which re-sends it exactly. */
  emoticonUnique: string | null
  /** Danmaku signature, shared by the socket message (`info[9].ct`) and its chat row (`data-ct`). */
  ct: string | null
}

/** A rendered `.chat-item.danmaku-item` row and the danmaku it shows. */
export interface DanmakuRow {
  node: HTMLElement
  /** From the socket when the row's `data-ct` matches a parsed message, else read off the row. */
  event: DanmakuEvent
}

export interface DanmakuSubscription {
  onMessage?: (event: DanmakuEvent) => void
}

export interface DanmakuRowSubscription {
  /** Called once with `.chat-items` as soon as it's available (immediately if already attached). */
  onAttach?: (container: HTMLElement) => void
  /** Called for each danmaku row added to the chat. */
  onRow?: (row: DanmakuRow) => void
  /** Also call `onRow` for every row already rendered at attach time. */
  emitExisting?: boolean
}

// B站 tags emote rows with these; they don't make a row anything other than a viewer danmaku.
const EMOTE_ROW_CLASSES = new Set(['chat-emoticon', 'bulge-emoticon'])

/** Whether a chat row's classes mark a plain viewer danmaku (optionally a bubble or emote one). */
export function isValidDanmakuClassList(classes: readonly string[]): boolean {
  if (!classes.includes('chat-item') || !classes.includes('danmaku-item')) return false
  const count = classes.filter(cls => !EMOTE_ROW_CLASSES.has(cls)).length
  if (count === 2) return true
  if (classes.includes('chat-colorful-bubble') && classes.includes('has-bubble') && count === 4) return true
  if (classes.includes('has-bubble') && count === 3) return true
  return false
}

export function isValidDanmakuNode(node: HTMLElement): boolean {
  return isValidDanmakuClassList(Array.from(node.classList))
}

/** Danmaku shown by a chat row; the DOM fallback for {@link danmakuFromMessage}. */
export function extractDanmakuInfo(node: HTMLElement): DanmakuEvent | null {
  const text = node.dataset.danmaku
  const replymid = node.dataset.replymid
  if (text === undefined || replymid === undefined) return null
  // User data lives on the chat-item root, not a descendant; descendant lookup is a fallback.
  const uname = node.dataset.uname ?? node.querySelector<HTMLElement>('[data-uname]')?.dataset.uname ?? null
  const uid = node.dataset.uid ?? node.querySelector<HTMLElement>('[data-uid]')?.dataset.uid ?? null
  const isReply = replymid !== '0'
  const isEmote = isEmoteDanmaku(node)
  return {
    text,
    uname,
    uid,
    isReply,
    // The root's `data-uname` is the sender; the `@` span carries the reply target.
    replyUname: isReply
      ? (node.querySelector<HTMLElement>('[data-show_reply="true"][data-uname]')?.dataset.uname ?? null)
      : null,
    isEmote,
    // B站 stores an emote row's `emoticon_unique` in `data-file-id`.
    emoticonUnique: (isEmote && node.dataset.fileId) || null,
    ct: node.dataset.ct || null,
  }
}

/** Whether a chat row is an emote danmaku, whose `data-danmaku` is the emote's name or `emoticon_unique`. */
export function isEmoteDanmaku(row: Pick<HTMLElement, 'dataset'>): boolean {
  // Not `.danmaku-item-right.emoticon`: text danmaku nest one around each inline emoji.
  return row.dataset.type === '1'
}

/** `extra` arrives JSON-encoded inside `info[0][15]`. */
function parseExtra(meta: unknown): Record<string, unknown> | null {
  const raw = readPath(meta, '15', 'extra')
  if (typeof raw !== 'string') return null
  try {
    const extra: unknown = JSON.parse(raw)
    return isRecord(extra) ? extra : null
  } catch {
    return null
  }
}

/** Danmaku carried by a socket `DANMU_MSG`; null when its shape isn't the one we know. */
export function danmakuFromMessage(msg: LiveMessageMap['DANMU_MSG']): DanmakuEvent | null {
  const meta: unknown = msg.info[0]
  const text: unknown = msg.info[1]
  const user: unknown = msg.info[2]
  if (!Array.isArray(meta) || typeof text !== 'string' || !Array.isArray(user)) return null
  const uid: unknown = user[0]
  const uname: unknown = user[1]
  const extra = parseExtra(meta)
  const replyMid = extra?.reply_mid
  const isReply = typeof replyMid === 'number' && replyMid !== 0
  const replyUname = extra?.reply_uname
  // `info[0][12]` is dm_type (1 = emote) and `info[0][13]` the emote; text danmaku carry the string `'{}'` there.
  const isEmote = meta[12] === 1
  const emote: unknown = isEmote ? meta[13] : null
  const emoticonUnique = readPath(emote, 'emoticon_unique')
  const ct = readPath(msg.info[9], 'ct')
  return {
    text,
    // Masked senders (logged-out viewers, anonymous rooms) arrive as uid 0; B站 decrypts anonymous ones only after the parse.
    uname: typeof uname === 'string' && uname ? uname : null,
    uid: typeof uid === 'number' && uid > 0 ? String(uid) : null,
    isReply,
    replyUname: isReply && typeof replyUname === 'string' && replyUname ? replyUname : null,
    isEmote,
    emoticonUnique: typeof emoticonUnique === 'string' && emoticonUnique ? emoticonUnique : null,
    ct: typeof ct === 'string' && ct ? ct : null,
  }
}

const FALLBACK_MIN_ROWS = 5
const FALLBACK_MIN_MS = 10_000

export interface DomFallbackGate {
  /** Record a danmaku delivered by the socket. */
  socketDanmaku(): void
  /** Whether a row the socket didn't deliver should reach data subscribers. */
  unmatchedRow(): boolean
}

/**
 * Decides when chat rows must feed data subscribers. B站 parses a socket message before it renders the
 * row, so rows that keep arriving while the tap has seen no danmaku mean the tap is blind. The time
 * floor keeps the history rows B站 renders on load from tripping it.
 */
export function createDomFallbackGate(now: () => number = Date.now): DomFallbackGate {
  let socketSeen = false
  let blindRows = 0
  let firstBlindAt = 0
  return {
    socketDanmaku() {
      socketSeen = true
    },
    unmatchedRow() {
      if (socketSeen) return false
      const at = now()
      if (blindRows++ === 0) firstBlindAt = at
      return blindRows >= FALLBACK_MIN_ROWS && at - firstBlindAt >= FALLBACK_MIN_MS
    },
  }
}

// Rows render shortly after their parse, so a few hundred recent messages cover any render backlog.
const RECENT_LIMIT = 500
// How long a danmaku can still be on the player overlay, so its right-click menu can name it.
const ON_SCREEN_MS = 20_000

const subscriptions = new Set<DanmakuSubscription>()
const rowSubscriptions = new Set<DanmakuRowSubscription>()
const recentByCt = new Map<string, { event: DanmakuEvent; at: number }>()
const gate = createDomFallbackGate()
let fallbackLogged = false
const counts = { socketDanmaku: 0, rowsFromSocket: 0, rowsFromDom: 0, fallbackEvents: 0 }
let stopSocket: (() => void) | null = null
let observer: MutationObserver | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let attached: HTMLElement | null = null

function emit(event: DanmakuEvent): void {
  for (const sub of subscriptions) {
    if (!sub.onMessage) continue
    try {
      sub.onMessage(event)
    } catch (err) {
      console.error('[danmaku-stream] onMessage error:', err)
    }
  }
}

function emitRow(sub: DanmakuRowSubscription, row: DanmakuRow): void {
  if (!sub.onRow) return
  try {
    sub.onRow(row)
  } catch (err) {
    console.error('[danmaku-stream] onRow error:', err)
  }
}

function handleSocketDanmaku(msg: LiveMessageMap['DANMU_MSG']): void {
  const event = danmakuFromMessage(msg)
  if (!event) return
  if (event.ct) {
    // Only another hook throwing inside JSON.parse makes B站 parse the same message twice.
    if (recentByCt.has(event.ct)) return
    recentByCt.set(event.ct, { event, at: Date.now() })
    if (recentByCt.size > RECENT_LIMIT) {
      const oldest = recentByCt.keys().next()
      if (!oldest.done) recentByCt.delete(oldest.value)
    }
  }
  gate.socketDanmaku()
  counts.socketDanmaku++
  emit(event)
}

/** The row's danmaku and whether the socket already delivered it. */
function resolveRow(node: HTMLElement): { event: DanmakuEvent; fromSocket: boolean } | null {
  const ct = node.dataset.ct
  const fromSocket = ct ? recentByCt.get(ct)?.event : undefined
  if (fromSocket) return { event: fromSocket, fromSocket: true }
  const event = extractDanmakuInfo(node)
  return event ? { event, fromSocket: false } : null
}

function handleAddedRow(node: HTMLElement): void {
  const resolved = resolveRow(node)
  if (!resolved) return
  const { event, fromSocket } = resolved
  if (fromSocket) counts.rowsFromSocket++
  else counts.rowsFromDom++
  if (!fromSocket && subscriptions.size > 0 && gate.unmatchedRow()) {
    if (!fallbackLogged) {
      fallbackLogged = true
      console.warn('[LAPLACE Chatterbox] JSON.parse tap sees no danmaku; reading chat rows instead')
    }
    counts.fallbackEvents++
    emit(event)
  }
  for (const sub of rowSubscriptions) emitRow(sub, { node, event })
}

function notifyAttach(container: HTMLElement, sub: DanmakuRowSubscription): void {
  if (sub.onAttach) {
    try {
      sub.onAttach(container)
    } catch (err) {
      console.error('[danmaku-stream] onAttach error:', err)
    }
  }
  if (!sub.emitExisting) return
  for (const node of container.querySelectorAll<HTMLElement>('.chat-item.danmaku-item')) {
    if (!isValidDanmakuNode(node)) continue
    const resolved = resolveRow(node)
    if (resolved) emitRow(sub, { node, event: resolved.event })
  }
}

function tryAttach(): boolean {
  const container = document.querySelector<HTMLElement>('.chat-items')
  if (!container) return false
  attached = container

  for (const sub of rowSubscriptions) notifyAttach(container, sub)

  observer = new MutationObserver(mutations => {
    for (const m of mutations) {
      for (let i = 0; i < m.addedNodes.length; i++) {
        const node = m.addedNodes[i]
        if (node instanceof HTMLElement && isValidDanmakuNode(node)) handleAddedRow(node)
      }
    }
  })
  observer.observe(container, { childList: true, subtree: false })
  return true
}

function ensureStarted(): void {
  stopSocket ??= onLiveMessage('DANMU_MSG', handleSocketDanmaku)
  if (attached || pollTimer) return
  if (tryAttach()) return
  pollTimer = setInterval(() => {
    if (tryAttach() && pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }, 1000)
}

function maybeStop(): void {
  if (subscriptions.size > 0 || rowSubscriptions.size > 0) return
  stopSocket?.()
  stopSocket = null
  recentByCt.clear()
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (observer) {
    observer.disconnect()
    observer = null
  }
  attached = null
}

/** Viewer danmaku as data, for engines that don't touch the chat DOM. */
export function subscribeDanmaku(sub: DanmakuSubscription): () => void {
  subscriptions.add(sub)
  ensureStarted()
  return () => {
    subscriptions.delete(sub)
    maybeStop()
  }
}

/** Chat rows with their danmaku, for features that inject UI into the rows. */
export function subscribeDanmakuRows(sub: DanmakuRowSubscription): () => void {
  rowSubscriptions.add(sub)
  if (attached) notifyAttach(attached, sub)
  ensureStarted()
  return () => {
    rowSubscriptions.delete(sub)
    maybeStop()
  }
}

export function getDanmakuContainer(): HTMLElement | null {
  return attached
}

/** Whether +1 would post both the same way: the same emote, or the same text to the same reply target. */
function repeatsAlike(a: DanmakuEvent, b: DanmakuEvent): boolean {
  return (
    a.isEmote === b.isEmote &&
    a.emoticonUnique === b.emoticonUnique &&
    a.isReply === b.isReply &&
    a.replyUname === b.replyUname
  )
}

/**
 * The danmaku a label naming only its text refers to (the player menu's): the newest match, socket first, then chat
 * rows. Null when danmaku on screen share the text but would repeat differently, such as an emote and its name typed
 * out, or a reply and a plain message: the caller then treats the label as plain text.
 */
export function findRecentDanmaku(text: string): DanmakuEvent | null {
  const matches = Array.from(recentByCt.values())
    .filter(({ event }) => event.text.trim() === text)
    .reverse()
  if (matches.length > 0) {
    const now = Date.now()
    const onScreen = matches.filter(({ at }) => now - at <= ON_SCREEN_MS)
    if (onScreen.length === 0) return matches[0].event
    const [newest, ...rest] = onScreen
    return rest.every(({ event }) => repeatsAlike(event, newest.event)) ? newest.event : null
  }
  // History rows, evicted entries, or a blind tap: without this an emote's display name would pass as plain text.
  const rows = attached ? Array.from(attached.querySelectorAll<HTMLElement>('.chat-item.danmaku-item')) : []
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].dataset.danmaku?.trim() !== text || !isValidDanmakuNode(rows[i])) continue
    const event = extractDanmakuInfo(rows[i])
    if (event) return event
  }
  return null
}

export interface DanmakuStreamStats {
  /** Some feature is reading danmaku; otherwise nothing below moves. */
  running: boolean
  /** Danmaku delivered by the socket. */
  socketDanmaku: number
  /** Chat rows matched to a socket danmaku by `data-ct`. */
  rowsFromSocket: number
  /** Chat rows read off the DOM (history, your own sends, or a blind tap). */
  rowsFromDom: number
  /** Rows fed to data subscribers because the tap saw no danmaku. */
  fallbackEvents: number
  fallbackActive: boolean
}

/** Counters since page load, for the settings 调试 section. */
export function getDanmakuStreamStats(): DanmakuStreamStats {
  return {
    running: subscriptions.size > 0 || rowSubscriptions.size > 0,
    ...counts,
    fallbackActive: fallbackLogged && counts.socketDanmaku === 0,
  }
}
