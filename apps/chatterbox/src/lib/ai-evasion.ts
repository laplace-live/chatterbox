import { BASE_URL } from './const'
import { isEmoticonUnique } from './emoticon'
import { appendLog } from './log'
import { enqueueDanmaku, SendPriority, type SendSource } from './send-queue'
import { aiEvasion, danmakuMaxUnits, invisibleChar } from './store'
import { getDanmakuUnits, getGraphemes, trimDanmakuByUnits } from './utils'
import { unwrapSegment, wrapSegment, wrapSplitUnits } from './wrap'

interface DetectionResult {
  hasSensitiveContent?: boolean
  sensitiveWords?: string[]
  severity?: string
  categories?: string[]
}

/** Calls Laplace chat-audit API to detect sensitive words. */
export async function detectSensitiveWords(text: string): Promise<DetectionResult> {
  try {
    const resp = await fetch(BASE_URL.LAPLACE_CHAT_AUDIT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        completionMetadata: { input: text },
      }),
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data: { completion?: DetectionResult } = await resp.json()
    return data.completion ?? { hasSensitiveContent: false }
  } catch (err) {
    console.error('AI detection error:', err)
    const msg = err instanceof Error ? err.message : String(err)
    appendLog(`⚠️ AI检测服务出错：${msg}`)
    return { hasSensitiveContent: false }
  }
}

function insertInvisibleChars(word: string): string {
  const graphemes = getGraphemes(word)
  return graphemes.join(invisibleChar.value)
}

export function replaceSensitiveWords(text: string, sensitiveWords: string[]): string {
  let result = text
  for (const word of sensitiveWords) {
    result = result.split(word).join(insertInvisibleChars(word))
  }
  return result
}

/** Splits an evaded message only when inserted invisible chars pushed it past `maxUnits`, preserving outer 【】 wrappers. */
export function splitEvadedMessage(evadedMessage: string, maxUnits: number): string[] {
  if (maxUnits <= 0 || getDanmakuUnits(evadedMessage) <= maxUnits) return [evadedMessage]
  const inner = unwrapSegment(evadedMessage)
  if (inner !== null) {
    return trimDanmakuByUnits(inner, wrapSplitUnits(maxUnits, true)).map(s => wrapSegment(s, true))
  }
  return trimDanmakuByUnits(evadedMessage, maxUnits)
}

export interface TryAiEvasionResult {
  success: boolean
  evadedMessage?: string
  error?: string
  /** The guard stopped a resend before it posted. */
  cancelled?: boolean
  /** Evaded chunks B站 accepted, including those before a failure. */
  posted?: number
}

/**
 * Attempts AI evasion for a failed message by detecting and replacing sensitive words, then resending.
 * @param guard Passed to every resend; `false` stops the retry before it posts.
 */
export async function tryAiEvasion(
  message: string,
  roomId: number,
  csrfToken: string,
  logPrefix: string,
  source: SendSource,
  guard?: () => boolean
): Promise<TryAiEvasionResult> {
  if (!aiEvasion.value) return { success: false }

  // Never evade an emote id: inserting chars breaks the exact match, so B站 re-sends it as literal text.
  // A fast emote send fails on rate-limit/dup, not a sensitive word, so evasion is the wrong remedy anyway.
  if (isEmoticonUnique(message)) return { success: false }

  appendLog(`🤖 ${logPrefix}AI规避：正在检测敏感词…`)

  const detection = await detectSensitiveWords(message)

  if (detection.hasSensitiveContent && detection.sensitiveWords && detection.sensitiveWords.length > 0) {
    appendLog(`🤖 ${logPrefix}检测到敏感词：${detection.sensitiveWords.join(', ')}，正在尝试规避…`)

    const evadedMessage = replaceSensitiveWords(message, detection.sensitiveWords)
    const chunks = splitEvadedMessage(evadedMessage, danmakuMaxUnits.value)
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]
      const suffix = chunks.length > 1 ? ` [${i + 1}/${chunks.length}]` : ''
      const retryResult = await enqueueDanmaku(chunk, roomId, csrfToken, SendPriority.MANUAL, source, guard)
      if (retryResult.cancelled) return { success: false, evadedMessage, cancelled: true, posted: i }
      if (!retryResult.success) {
        appendLog(`❌ ${logPrefix}AI规避失败${suffix}: ${chunk}，原因：${retryResult.error}`)
        return { success: false, evadedMessage, error: retryResult.error, posted: i }
      }
      appendLog(`✅ ${logPrefix}AI规避成功${suffix}: ${chunk}`)
    }
    return { success: true, evadedMessage, posted: chunks.length }
  }

  appendLog(`⚠️ ${logPrefix}无法检测到敏感词，请手动检查`)
  return { success: false }
}
