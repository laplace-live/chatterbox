import { computed, signal } from '@preact/signals'

import { tryAiEvasion } from './ai-evasion'
import { ensureRoomId, getCsrfToken } from './api'
import { formatEmoteReject, isEmoteId, isEmoticonUnique } from './emoticon'
import { describeLlmGap, polishWithLlm } from './llm-tasks'
import { appendLog } from './log'
import { applyReplacements } from './replacement'
import { applyRoadRageOnSend, previewRoadRageText } from './road-rage'
import { enqueueDanmaku, SendPriority } from './send-queue'
import {
  danmakuMaxUnits,
  fasongText,
  invisibleChar,
  normalSendRoadRage,
  normalSendWrapBrackets,
  normalSendYolo,
} from './store'
import { countDanmakuMessages, errorMessage, getGraphemes, processDanmakuMessages } from './utils'
import { wrapSegment, wrapSplitUnits } from './wrap'

/** Shared lock across 常规发送 and the floating input box while an LLM polish is in flight. */
export const normalSendPolishing = signal(false)

/** Estimate how many danmaku segments `raw` will split into after replacements, Road Rage, and bracket wrapping. */
function previewNormalSendCount(raw: string): number {
  const trimmed = raw.trim()
  if (!trimmed) return 0
  if (isEmoteId(trimmed)) return 1
  const replaced = applyReplacements(trimmed)
  const trimmedPreview = replaced.trim()
  if (!trimmedPreview) return 0
  if (isEmoteId(trimmedPreview)) return 1
  const preview = previewRoadRageText(trimmed, replaced, invisibleChar.value, normalSendRoadRage.value)
  return countDanmakuMessages(preview, wrapSplitUnits(danmakuMaxUnits.value, normalSendWrapBrackets.value))
}

/** Segment and grapheme counts of the shared `fasongText` draft, for both composers. */
export const normalSendPreview = computed(() => ({
  msgCount: previewNormalSendCount(fasongText.value),
  charCount: getGraphemes(fasongText.value).length,
}))

/** Polish the shared `fasongText` input in place; returns whether it succeeded. */
export async function polishNormalSendInput(): Promise<boolean> {
  if (normalSendPolishing.value) return false
  const original = fasongText.value.trim()
  if (!original) {
    appendLog('⚠️ 消息内容不能为空')
    return false
  }
  normalSendPolishing.value = true
  try {
    const polished = await polishWithLlm('normalSend', original)
    if (!polished) {
      appendLog('⚠️ AI 返回为空，已保留原文')
      return false
    }
    fasongText.value = polished
    appendLog(`✨ AI 润色：${original} → ${polished}`)
    return true
  } catch (err) {
    appendLog(`❌ AI 润色失败：${errorMessage(err)}`)
    return false
  } finally {
    normalSendPolishing.value = false
  }
}

/** Run a manual send with this room's id and csrf token; logs a missing login, and anything thrown as `${errorPrefix}：…`. */
export async function runManualSend(
  send: (roomId: number, csrfToken: string) => Promise<void>,
  errorPrefix = '🔴 发送出错'
): Promise<void> {
  try {
    const roomId = await ensureRoomId()
    const csrfToken = getCsrfToken()
    if (!csrfToken) {
      appendLog('❌ 未找到登录信息，请先登录 Bilibili')
      return
    }
    await send(roomId, csrfToken)
  } catch (err) {
    appendLog(`${errorPrefix}：${errorMessage(err)}`)
  }
}

/** Validate, apply replacements and Road Rage dedup, split into segments, and enqueue the manual send. */
async function sendNormalDanmaku(): Promise<void> {
  const originalMessage = fasongText.value.trim()
  if (!originalMessage) {
    appendLog('⚠️ 消息内容不能为空')
    return
  }
  const reject = (log: string) => {
    appendLog(log)
    fasongText.value = ''
  }

  // Checked before replacements too, which could turn a cross-room ID (echoed back as plain text) into other text.
  const earlyReject = formatEmoteReject(originalMessage, '手动表情')
  if (earlyReject) return reject(earlyReject)
  const replaced = isEmoticonUnique(originalMessage) ? originalMessage : applyReplacements(originalMessage)
  const trimmedProcessed = replaced.trim()
  if (!trimmedProcessed) return reject(`⚠️ 消息替换后为空，未发送：${originalMessage}`)
  const emoteReject = formatEmoteReject(trimmedProcessed, '手动表情')
  if (emoteReject) return reject(emoteReject)
  const isEmote = isEmoticonUnique(trimmedProcessed)
  const processedMessage = isEmote ? trimmedProcessed : replaced
  const wasReplaced = originalMessage !== processedMessage
  fasongText.value = ''

  await runManualSend(async (roomId, csrfToken) => {
    const { text, roadRaged, settle } = applyRoadRageOnSend({
      original: originalMessage,
      processed: processedMessage,
      char: invisibleChar.value,
      enabled: normalSendRoadRage.value,
      isEmote,
    })

    // Never wrap emotes (【】 breaks the ID); reserve wrapper units for text segments.
    const wrap = normalSendWrapBrackets.value
    const segments = isEmote
      ? [text]
      : processDanmakuMessages(text, wrapSplitUnits(danmakuMaxUnits.value, wrap)).map(s => wrapSegment(s, wrap))
    const total = segments.length

    let delivered = false
    try {
      for (const [i, segment] of segments.entries()) {
        const result = await enqueueDanmaku(segment, roomId, csrfToken, SendPriority.MANUAL, 'manual')
        if (result.success) delivered = true
        const baseLabel = result.isEmoticon ? '手动表情' : roadRaged ? '手动·路怒' : '手动'
        const label = total > 1 ? `${baseLabel} [${i + 1}/${total}]` : baseLabel
        const displayMsg = wasReplaced && total === 1 ? `${originalMessage} → ${segment}` : segment

        appendLog(result, label, displayMsg)
        if (!result.success) {
          const evaded = await tryAiEvasion(segment, roomId, csrfToken, '', 'manual')
          if (evaded.success) delivered = true
        }
      }
    } finally {
      settle(delivered)
    }
  })
}

/** Enter-key / manual submit handler; in YOLO mode polishes first and aborts if the LLM is unusable. */
async function submitNormalSend(): Promise<void> {
  // Composers stay focused (read-only) while polishing, so Enter still lands here; sending now would race the polish.
  if (normalSendPolishing.value) return
  if (normalSendYolo.value) {
    const llmGap = describeLlmGap('normalSend')
    if (llmGap !== null) {
      appendLog(`❌ YOLO 模式已开启，但 ${llmGap}。请检查配置或先关闭 YOLO 模式。`)
      return
    }
    const ok = await polishNormalSendInput()
    if (!ok) return
  }
  await sendNormalDanmaku()
}

/** Shared composer keys: Enter sends (YOLO polishes first), Alt+Enter polishes in place, Shift+Enter breaks the line. */
export function handleNormalSendKeyDown(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'isComposing' | 'preventDefault'>
): void {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  if (!e.altKey) {
    void submitNormalSend()
    return
  }
  // Same gate as the disabled AI 润色 button: a half-configured provider would send a doomed request.
  const llmGap = describeLlmGap('normalSend')
  if (llmGap === null) void polishNormalSendInput()
  else appendLog(`❌ AI 润色不可用：${llmGap}`)
}
