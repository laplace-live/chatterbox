import { tryAiEvasion } from './ai-evasion'
import { appendLog } from './log'
import { applyReplacements } from './replacement'
import { enqueueDanmaku, SendPriority, type SendSource } from './send-queue'
import { danmakuMaxUnits } from './store'
import { formatDanmakuError, processDanmakuMessages } from './utils'
import { wrapSegment, wrapSplitUnits } from './wrap'

export interface RelayTextOptions {
  roomId: number
  csrfToken: string
  /** Log label; split sends append ` [i/n]`. */
  label: string
  source: SendSource
  wrapBrackets: boolean
  /** Checked before every post, AI evasion included; `false` stops the relay. */
  guard?: () => boolean
  /** Runs before each segment with how many have posted so far. */
  onProgress?: (sent: number, total: number) => void
  /** Runs each time B站 accepts a post, AI-evasion retries included. */
  onPosted?: () => void
}

export interface RelayTextResult {
  status: 'sent' | 'partial' | 'failed' | 'cancelled'
  sent: number
  total: number
  /** First rejection reason, ready to show. */
  error?: string
}

// One relay at a time across features, so two split relays never interleave their segments.
let queue: Promise<unknown> = Promise.resolve()

/** Send `text` the way 常规发送 would: replacement rules, split at the room cap (【】 reserved), AI evasion on rejection. */
export function relayText(text: string, options: RelayTextOptions): Promise<RelayTextResult> {
  const run = queue.then(() => relayNow(text, options))
  queue = run.catch(() => {})
  return run
}

async function relayNow(text: string, options: RelayTextOptions): Promise<RelayTextResult> {
  const { roomId, csrfToken, label, source, wrapBrackets, guard, onProgress, onPosted } = options
  const replaced = applyReplacements(text.trim()).trim()
  if (!replaced) return { status: 'failed', sent: 0, total: 0, error: '替换规则处理后内容为空' }

  const segments = processDanmakuMessages(replaced, wrapSplitUnits(danmakuMaxUnits.value, wrapBrackets)).map(segment =>
    wrapSegment(segment, wrapBrackets)
  )
  const total = segments.length
  let sent = 0
  let partial = false
  let error: string | undefined
  for (const [i, segment] of segments.entries()) {
    onProgress?.(sent, total)
    const segmentLabel = total > 1 ? `${label} [${i + 1}/${total}]` : label
    const result = await enqueueDanmaku(segment, roomId, csrfToken, SendPriority.MANUAL, source, guard)
    appendLog(result, segmentLabel, segment)
    if (result.success) {
      sent++
      onPosted?.()
      continue
    }
    // Checked before evasion too, so a stopped relay never sends the segment to the audit endpoint.
    if (result.cancelled || (guard && !guard())) return { status: 'cancelled', sent, total }
    const evaded = await tryAiEvasion(segment, roomId, csrfToken, segmentLabel, source, guard)
    const evadedPosted = (evaded.posted ?? 0) > 0
    if (evadedPosted) onPosted?.()
    if (evaded.cancelled) return { status: 'cancelled', sent, total }
    if (evaded.success) {
      sent++
      continue
    }
    partial ||= evadedPosted
    error ??= formatDanmakuError(result.error)
  }
  return { status: sent === total ? 'sent' : sent > 0 || partial ? 'partial' : 'failed', sent, total, error }
}
