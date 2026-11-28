import { computed, signal } from '@preact/signals'

import type { DanmakuEvent } from './danmaku-stream'

import { ensureRoomId, getCsrfToken, getDedeUid, setRandomDanmakuColor } from './api'
import { isCopyNinjaMember } from './copy-ninja/settings'
import { subscribeDanmaku } from './danmaku-stream'
import { autoBlendDecisionEnabled } from './decision-settings'
import { decideAutoBlendCandidate } from './decision-tasks'
import {
  emoticonSendBlock,
  findEmoticon,
  formatLockedEmoticonReject,
  formatUnavailableEmoticonReject,
  isLockedEmoticon,
  isUnavailableEmoticon,
} from './emoticon'
import { isLlmReady, polishWithLlm } from './llm-tasks'
import { appendLog } from './log'
import { compileMessageBlacklist, testMessageBlacklist } from './message-blacklist'
import { applyReplacements } from './replacement'
import { enqueueDanmaku, SendPriority } from './send-queue'
import {
  autoBlendAvoidRepeat,
  autoBlendAvoidRepeatCount,
  autoBlendCooldownAuto,
  autoBlendCooldownSec,
  autoBlendEnabled,
  autoBlendMessageBlacklist,
  autoBlendMinOccurrences,
  autoBlendRandomDrop,
  autoBlendRandomDropPercent,
  autoBlendUniqueUsers,
  autoBlendUseReplacements,
  autoBlendUserBlacklist,
  autoBlendWindowSec,
  autoBlendYolo,
  danmakuMaxUnits,
  invisibleChar,
  randomChar,
  randomColor,
  visionEnabled,
} from './store'
import { addRandomCharacter, trimDanmakuByUnits } from './utils'
import { currentScene } from './vision/scene-memory'

interface Counter {
  uniqueUids: Set<string>
  totalCount: number
  firstSeenAt: number
  lastSeenAt: number
}

/** A single row in the live "融入候选" leaderboard surfaced in the UI. */
export interface AutoBlendCandidate {
  text: string
  uniqueUsers: number
  totalCount: number
}

/** UI-facing live status: top-N candidates + room rhythm + cooldown info. */
export interface AutoBlendStatusValue {
  candidates: AutoBlendCandidate[]
  /** Seconds left in the post-trigger freeze, or 0 when not cooling down. */
  cooldownRemainingSec: number
  /** Rounded chats-per-minute of the room (excluding our own self-echoes). */
  chatsPerMinute: number
  /** Cooldown that would engage if `triggerSend` fired now (fixed or CPM-derived). */
  cooldownEffectiveSec: number
}

/** How many candidates to surface in the UI leaderboard. */
export const CANDIDATE_LIMIT = 3
const SNAPSHOT_INTERVAL_MS = 500

// CPM sampling window; short enough to catch surges, long enough to smooth noise.
const CPM_WINDOW_SEC = 30
// Extrapolation floor: caps absurd CPMs from a fresh tracker (one msg 100 ms in → 600/min).
const CPM_MIN_WINDOW_MS = 2000

const COOLDOWN_FLOOR_SEC = 2
const COOLDOWN_CEILING_SEC = 60
// Stealth factor: ~K/60 other messages land between our sends at any chat speed.
const COOLDOWN_STEALTH_K = 300

const SCENE_MAX_AGE_MS = 30_000

const counters = new Map<string, Counter>()
// Timestamps (ms) of every non-self danmaku; tracks ROOM activity, so includes
// messages that don't qualify as candidates. Pruned to `CPM_WINDOW_SEC` per read.
const messageTimestamps: number[] = []
// Global hard cooldown: while `Date.now() < cooldownUntil` every danmaku is
// discarded, so post-trigger noise can't stack into a back-to-back auto-send.
let cooldownUntil = 0

let unsubscribe: (() => void) | null = null
let snapshotTimer: ReturnType<typeof setInterval> | null = null
let myUid: string | null = null
let sendController: AbortController | null = null
const recentDecisionMessages: { text: string; receivedAt: number }[] = []
// Processed trends, including decision skips, participate in optional repeat suppression.
let recentTriggeredTexts: string[] = []

/** Live snapshot consumed by `AutoBlendControls`: candidates, CPM, cooldown countdown. */
export const autoBlendStatus = signal<AutoBlendStatusValue>({
  candidates: [],
  cooldownRemainingSec: 0,
  chatsPerMinute: 0,
  cooldownEffectiveSec: 0,
})

/** True while the decision model is judging the in-flight trigger. */
export const decisionPending = signal(false)

function pruneExpired(now: number): void {
  const windowMs = autoBlendWindowSec.value * 1000
  for (const [k, c] of counters) {
    if (now - c.lastSeenAt > windowMs) counters.delete(k)
  }
}

function pruneOldTimestamps(now: number): void {
  const cutoff = now - CPM_WINDOW_SEC * 1000
  let i = 0
  while (i < messageTimestamps.length && messageTimestamps[i] < cutoff) i++
  if (i > 0) messageTimestamps.splice(0, i)
}

/** Current chats-per-minute, extrapolated from the tracked span (floored by `CPM_MIN_WINDOW_MS`). */
function getCurrentCpm(now: number): number {
  pruneOldTimestamps(now)
  const n = messageTimestamps.length
  if (n === 0) return 0
  const spanMs = now - messageTimestamps[0]
  const windowMs = Math.max(CPM_MIN_WINDOW_MS, Math.min(spanMs, CPM_WINDOW_SEC * 1000))
  return Math.round((n * 60_000) / windowMs)
}

/** Map CPM to a cooldown (sec) via `K / cpm`, clamped to floor/ceiling; cpm 0 → ceiling. */
function computeAutoCooldownSec(cpm: number): number {
  if (cpm <= 0) return COOLDOWN_CEILING_SEC
  const auto = Math.round(COOLDOWN_STEALTH_K / cpm)
  return Math.min(COOLDOWN_CEILING_SEC, Math.max(COOLDOWN_FLOOR_SEC, auto))
}

/** The cooldown that would be engaged if `triggerSend` fired right now. */
function getEffectiveCooldownSec(now: number): number {
  if (!autoBlendCooldownAuto.value) return autoBlendCooldownSec.value
  return computeAutoCooldownSec(getCurrentCpm(now))
}

function candidatesEqual(a: AutoBlendCandidate[], b: AutoBlendCandidate[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.text !== y.text || x.uniqueUsers !== y.uniqueUsers || x.totalCount !== y.totalCount) return false
  }
  return true
}

/** Recompute the UI snapshot; writes `autoBlendStatus` only on change to avoid spurious re-renders. */
function emitStatus(now: number): void {
  const cooldownRemainingSec = Math.max(0, Math.ceil((cooldownUntil - now) / 1000))
  const chatsPerMinute = getCurrentCpm(now)
  const cooldownEffectiveSec = autoBlendCooldownAuto.value
    ? computeAutoCooldownSec(chatsPerMinute)
    : autoBlendCooldownSec.value

  const candidates: AutoBlendCandidate[] = []
  for (const [text, c] of counters) {
    candidates.push({ text, uniqueUsers: c.uniqueUids.size, totalCount: c.totalCount })
  }
  // Sort by total, then unique users, then text for a stable order (else the leaderboard jitters).
  candidates.sort(
    (a, b) => b.totalCount - a.totalCount || b.uniqueUsers - a.uniqueUsers || a.text.localeCompare(b.text, 'zh-Hans-CN')
  )
  if (candidates.length > CANDIDATE_LIMIT) candidates.length = CANDIDATE_LIMIT

  const prev = autoBlendStatus.peek()
  if (
    prev.cooldownRemainingSec === cooldownRemainingSec &&
    prev.chatsPerMinute === chatsPerMinute &&
    prev.cooldownEffectiveSec === cooldownEffectiveSec &&
    candidatesEqual(prev.candidates, candidates)
  ) {
    return
  }

  autoBlendStatus.value = { candidates, cooldownRemainingSec, chatsPerMinute, cooldownEffectiveSec }
}

// `computed` so patterns compile once per blacklist edit, not per danmaku (hot path).
const messageBlacklistMatcher = computed(() => compileMessageBlacklist(Object.keys(autoBlendMessageBlacklist.value)))

/** Whether the sender or text is blacklisted; such danmaku neither count toward trends nor reach the decision model. */
function isBlacklisted(uid: string | null, text: string, displayText = text): boolean {
  if (uid && uid in autoBlendUserBlacklist.value) return true
  // Literal entries match the whole trimmed text; `/pattern/flags` catch evasion variants (口交 / 口***交 / 口 活 交).
  // An emote also matches by its display name, which is what the chat-row menu blacklists.
  const matcher = messageBlacklistMatcher.value
  return testMessageBlacklist(matcher, text) || (displayText !== text && testMessageBlacklist(matcher, displayText))
}

function recordDanmaku(ev: DanmakuEvent): void {
  const { uid, isReply } = ev
  // An emote trends by its `emoticon_unique`, which also sends it, but only if this account can use it; its text is
  // only a display name, and an emote the account can't use would go out as its raw ID.
  const unsendableEmote = ev.isEmote && (!ev.emoticonUnique || emoticonSendBlock(ev.emoticonUnique) !== null)
  if (!autoBlendEnabled.value) return

  // Self-echo and Copy Ninja group copies: filtered above the cooldown gate so they never inflate CPM or
  // counters; otherwise N mirrors copying one line look like an N-user trend and re-trigger the master.
  if (uid && ((myUid && uid === myUid) || isCopyNinjaMember(uid))) return

  const now = Date.now()
  // CPM reflects ROOM activity, so record even messages filtered out below.
  messageTimestamps.push(now)

  const displayText = ev.text.trim()
  const text = ev.emoticonUnique ?? displayText
  if (autoBlendDecisionEnabled.value && text && !unsendableEmote && !isBlacklisted(uid, text, displayText)) {
    recentDecisionMessages.push({ text: text.slice(0, 200), receivedAt: now })
    if (recentDecisionMessages.length > 20) recentDecisionMessages.shift()
  }

  // Short-circuit the global freeze before any filtering so nothing leaks through.
  if (now < cooldownUntil) return

  if (!text) return
  // @ replies target one user, never a trend.
  if (isReply) return

  // Don't let an exact repeat of a recently triggered trend (sent, randomly dropped, or decision-skipped) re-trigger; skipped pre-counter so it stays off the leaderboard.
  if (autoBlendAvoidRepeat.value && recentTriggeredTexts.slice(-autoBlendAvoidRepeatCount.value).includes(text)) return

  if (isBlacklisted(uid, text, displayText)) return

  // Locked emotes (fan-club / 舰长 / 提督 / 总督) can't be auto-sent; keep them out of `counters` so they
  // don't accumulate an unactionable trend or waste a `triggerSend` cooldown. `triggerSend` re-checks the cache race.
  if (isLockedEmoticon(text)) return

  // Cross-room emote IDs (`room_<otherRoom>_<id>`) would land as plain text; drop like locked emotes.
  // `isUnavailableEmoticon` is a no-op until the cache loads, so current-room IDs aren't filtered during startup.
  if (isUnavailableEmoticon(text)) return

  // Would send as raw text: a display name (e.g. "应援") or an ID this account can't use.
  if (unsendableEmote) return

  pruneExpired(now)

  let c = counters.get(text)
  if (!c) {
    c = { uniqueUids: new Set(), totalCount: 0, firstSeenAt: now, lastSeenAt: now }
    counters.set(text, c)
  }
  c.totalCount++
  c.lastSeenAt = now
  if (uid) c.uniqueUids.add(uid)

  // Require both distinct-user and total-occurrence thresholds; fall back to totalCount when uid extraction fails.
  const effectiveUniqueUsers = c.uniqueUids.size > 0 ? c.uniqueUids.size : c.totalCount
  if (effectiveUniqueUsers >= autoBlendUniqueUsers.value && c.totalCount >= autoBlendMinOccurrences.value) {
    void triggerSend(text, c.uniqueUids.size, c.totalCount)
  }
}

/** Record a processed trend for the `autoBlendAvoidRepeat` last-N check. */
function recordRecentTrigger(text: string): void {
  recentTriggeredTexts.push(text)
  const avoidCap = autoBlendAvoidRepeatCount.value
  if (recentTriggeredTexts.length > avoidCap) recentTriggeredTexts = recentTriggeredTexts.slice(-avoidCap)
}

async function triggerSend(originalText: string, uniqueUsers: number, totalCount: number): Promise<void> {
  // Bail without engaging cooldown if a send is in-flight, so the trend keeps accumulating.
  if (sendController) return

  const senderInfo = uniqueUsers > 0 ? `${uniqueUsers} 人 / ${totalCount} 条` : `${totalCount} 条`

  // Safety net for the cache-load race that `recordDanmaku` missed; bail before cooldown/clear, drop so it can't re-fire.
  if (isLockedEmoticon(originalText)) {
    counters.delete(originalText)
    appendLog(formatLockedEmoticonReject(originalText, '自动融入(表情)'))
    return
  }

  // Same race / handling for cross-room emote IDs; by trigger time the cache has reliably loaded.
  if (isUnavailableEmoticon(originalText)) {
    counters.delete(originalText)
    appendLog(formatUnavailableEmoticonReject(originalText, '自动融入(表情)'))
    return
  }

  // Dice roll before any send work. No cooldown on a drop (nothing was sent); the counter is cleared so it
  // must re-accumulate from scratch, and it counts as a recent trigger so `autoBlendAvoidRepeat` mutes it like a real send.
  const dropPercent = autoBlendRandomDrop.value ? autoBlendRandomDropPercent.value : 0
  if (dropPercent > 0 && Math.random() * 100 < dropPercent) {
    counters.delete(originalText)
    recordRecentTrigger(originalText)
    appendLog(`🎲 自动融入随机丢弃 (${senderInfo}，${dropPercent}%): ${originalText}`)
    return
  }

  const controller = new AbortController()
  sendController = controller
  const isCurrent = () => sendController === controller && autoBlendEnabled.value
  const decisionRequired = autoBlendDecisionEnabled.value
  const now = Date.now()
  const contextCutoff = now - autoBlendWindowSec.value * 1000
  // Emote IDs become display names so the context reads like the (also mapped) candidate.
  const decisionContext = decisionRequired
    ? recentDecisionMessages
        .filter(entry => entry.receivedAt >= contextCutoff)
        .map(entry => findEmoticon(entry.text)?.emoji || entry.text)
    : []
  const scene = visionEnabled.value ? currentScene(SCENE_MAX_AGE_MS, now)?.scene : undefined
  // Engage the freeze and clear counters before the await; read cooldown fresh (not the snapshot signal)
  // so a bursty room gets an aggressive cooldown the moment it triggers.
  cooldownUntil = now + getEffectiveCooldownSec(now) * 1000
  counters.clear()
  try {
    const csrfToken = getCsrfToken()
    if (!csrfToken) {
      appendLog('🚲 自动融入：未登录，跳过')
      return
    }
    const roomId = await ensureRoomId()
    if (!isCurrent()) return

    const emote = findEmoticon(originalText)
    const isEmote = emote !== null
    const shouldPolish = autoBlendYolo.value && !isEmote
    if (shouldPolish && !isLlmReady('autoBlend')) {
      // Cooldown is already engaged — prevents log-spam re-firing while misconfigured. Checked before the paid decision.
      appendLog('🚲 自动融入 YOLO 已开启，但 LLM 配置不完整，本轮跳过')
      return
    }

    if (decisionRequired) {
      decisionPending.value = true
      try {
        const candidate = emote?.emoji || originalText
        const decision = await decideAutoBlendCandidate(candidate, decisionContext, controller.signal, scene)
        if (!isCurrent()) return
        appendLog(`🧭 自动融入决策${decision.send ? '通过' : '跳过'}：${decision.reason}：${originalText}`)
        if (!decision.send) {
          // Skips are deduplicated like sends; failures aren't, so a timed-out trend can retry.
          recordRecentTrigger(originalText)
          return
        }
      } catch (err) {
        if (isCurrent()) {
          const message = err instanceof Error ? err.message : String(err)
          appendLog(`⚠️ 自动融入决策失败，本轮跳过：${message}`)
        }
        return
      } finally {
        if (sendController === controller) decisionPending.value = false
      }
    }

    // Polish the ORIGINAL trend (not the post-replacement string) so the LLM sees natural Chinese;
    // once per trigger (not per repeat) to bound cost. Skipped for emotes (opaque ID → useless plain text).
    let yoloed = originalText
    // Re-read so turning YOLO off during the decision skips the paid polish.
    if (shouldPolish && autoBlendYolo.value) {
      try {
        const polished = await polishWithLlm('autoBlend', originalText, { signal: controller.signal, scene })
        if (!isCurrent()) return
        if (!polished.trim()) {
          // Empty polish = refusal; bail rather than send an empty danmaku.
          appendLog('⚠️ 自动融入 AI 返回为空，本轮跳过')
          return
        }
        appendLog(`✨ 自动融入 AI 润色：${originalText} → ${polished}`)
        yoloed = polished
      } catch (err) {
        if (isCurrent()) {
          const msg = err instanceof Error ? err.message : String(err)
          appendLog(`🔴 自动融入 AI 润色失败：${msg}`)
        }
        return
      }
    }

    const useReplacements = autoBlendUseReplacements.value && !isEmote
    const replaced = useReplacements ? applyReplacements(yoloed) : yoloed
    // Drives the `→` arrow in the log when any transform (YOLO or replacement) changed the string.
    const wasReplaced = replaced !== originalText

    appendLog(`🚲 自动融入触发 (${senderInfo}): ${originalText}`)

    // Record before sending so `autoBlendAvoidRepeat` holds even if the send fails.
    recordRecentTrigger(originalText)

    let toSend = replaced
    if (!isEmote && randomChar.value) toSend = addRandomCharacter(toSend, invisibleChar.value)
    if (!isEmote) toSend = trimDanmakuByUnits(toSend, danmakuMaxUnits.value)[0] ?? toSend

    if (!isEmote && randomColor.value) {
      await setRandomDanmakuColor(roomId, csrfToken)
    }

    if (!isCurrent()) return
    const result = await enqueueDanmaku(toSend, roomId, csrfToken, SendPriority.AUTO, 'blend', isCurrent)
    const label = result.isEmoticon ? '自动融入(表情)' : '自动融入'
    const display = wasReplaced || toSend !== originalText ? `${originalText} → ${toSend}` : toSend
    appendLog(result, label, display)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    appendLog(`🔴 自动融入出错：${msg}`)
  } finally {
    if (sendController === controller) sendController = null
  }
}

export function startAutoBlend(): void {
  if (unsubscribe) return
  myUid = getDedeUid() ?? null

  unsubscribe = subscribeDanmaku({
    onMessage: recordDanmaku,
  })

  // One timer drives both the safety-net prune (when the room is quiet) and the UI snapshot.
  if (snapshotTimer === null) {
    snapshotTimer = setInterval(() => {
      const now = Date.now()
      pruneExpired(now)
      emitStatus(now)
    }, SNAPSHOT_INTERVAL_MS)
  }
}

export function stopAutoBlend(): void {
  sendController?.abort()
  sendController = null
  decisionPending.value = false
  if (snapshotTimer) {
    clearInterval(snapshotTimer)
    snapshotTimer = null
  }
  if (unsubscribe) {
    unsubscribe()
    unsubscribe = null
  }
  counters.clear()
  messageTimestamps.length = 0
  cooldownUntil = 0
  recentTriggeredTexts = []
  recentDecisionMessages.length = 0
  autoBlendStatus.value = { candidates: [], cooldownRemainingSec: 0, chatsPerMinute: 0, cooldownEffectiveSec: 0 }
}
