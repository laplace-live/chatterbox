import type { DanmakuConfigResponse } from '../types'

import {
  ensureRoomId,
  fetchDanmakuMaxLength,
  fetchEmoticons,
  getCsrfToken,
  getSpmPrefix,
  setDanmakuMode,
  setRandomDanmakuColor,
} from './api'
import { BASE_URL } from './const'
import { formatEmoteReject, isEmoteId } from './emoticon'
import { isLlmReady, polishWithLlm } from './llm-tasks'
import { appendLog } from './log'
import { applyReplacements } from './replacement'
import { enqueueDanmaku, SendPriority } from './send-queue'
import {
  activeTemplateIndex,
  autoSendYolo,
  availableDanmakuColors,
  cachedRoomId,
  effectiveAutoSendMaxUnits,
  forceScrollDanmaku,
  invisibleChar,
  msgSendInterval,
  msgTemplates,
  randomChar,
  randomColor,
  randomInterval,
  roomDanmakuUnits,
  sendMsg,
} from './store'
import {
  abortableSleep,
  errorMessage,
  getDanmakuUnits,
  processDanmakuMessages,
  resolveSendDelayMs,
  trimDanmakuByUnits,
} from './utils'
import { cachedWbiKeys, encodeWbi, waitForWbiKeys } from './wbi'

const CAP_LOOKUP_RETRY_MS = 30_000

/** A danmaku to send; `replacedFrom` is the pre-replacement text shown in the log. */
interface SendItem {
  text: string
  replacedFrom?: string
}

/** Built upfront so `[i/N]` has a stable denominator; a string is a YOLO segment, polished just before its send. */
type SendTask = SendItem | string

let currentAbort: AbortController | null = null

export function cancelLoop(): void {
  currentAbort?.abort()
  currentAbort = null
}

/** 独轮车 turning itself off: log why and flip `sendMsg`. */
function stopLoop(message: string): void {
  appendLog(message)
  sendMsg.value = false
}

/** Replacements run before randomChar and unit splitting so expanded text never overruns `maxUnits`. */
function toSendItems(source: string, maxUnits: number, randomChar: string | undefined): SendItem[] {
  const trimmed = source.trim()
  if (isEmoteId(trimmed)) return [{ text: trimmed }]
  const replaced = applyReplacements(source)
  const replacedFrom = replaced !== source ? source : undefined
  const trimmedReplaced = replaced.trim()
  if (isEmoteId(trimmedReplaced)) return [{ text: trimmedReplaced, replacedFrom }]
  const chunks = processDanmakuMessages(replaced, maxUnits, randomChar)
  return chunks.map(text => ({ text, replacedFrom: chunks.length === 1 ? replacedFrom : undefined }))
}

/** YOLO-polish one segment: `[]` skips it (already logged), `null` means 停车 aborted the polish. */
async function polishToSendItems(
  text: string,
  randomChar: string | undefined,
  signal: AbortSignal
): Promise<SendItem[] | null> {
  try {
    const polished = await polishWithLlm('autoSend', text, { signal })
    if (!polished.trim()) {
      // Empty polish = refusal.
      appendLog(`⚠️ 独轮车 AI 返回为空，跳过本段：${text}`)
      return []
    }
    appendLog(`✨ 独轮车 AI 润色：${text} → ${polished}`)
    // Re-split: the replaced output may exceed the cap, and randomChar (kept off the LLM input) applies now.
    const items = toSendItems(polished, effectiveAutoSendMaxUnits.value, randomChar)
    if (items.length === 0) appendLog(`⚠️ 独轮车替换后为空，跳过本段：${polished}`)
    return items
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null
    appendLog(`🔴 独轮车 AI 润色失败，跳过本段：${errorMessage(err)}`)
    return []
  }
}

/** Send one 独轮车 round; resolves `false` when 停车 aborted it, `true` when it ran out or `sendMsg` turned off. */
async function sendRound(
  tasks: SendTask[],
  roomId: number,
  csrfToken: string,
  randomChar: string | undefined,
  signal: AbortSignal
): Promise<boolean> {
  const interval = msgSendInterval.value
  const enableRandomInterval = randomInterval.value
  const enableRandomColor = randomColor.value
  // Every send or skip waits out the interval, so a broken LLM or a run of skips never spins past the cadence.
  const pace = () => abortableSleep(resolveSendDelayMs(interval, enableRandomInterval), signal)
  const total = tasks.length

  for (const [i, task] of tasks.entries()) {
    if (signal.aborted) return false
    if (!sendMsg.value) return true
    const sendItems = typeof task === 'string' ? await polishToSendItems(task, randomChar, signal) : [task]
    if (!sendItems) return false
    if (sendItems.length === 0) {
      if (!(await pace())) return false
      continue
    }
    const label = (base: string) => (total > 1 ? `${base} [${i + 1}/${total}]` : base)

    // Sub-items (2+ when polish or a mid-round cap drop splits a task) share one `[i+1/total]` label.
    for (let j = 0; j < sendItems.length; j++) {
      if (signal.aborted) return false
      if (!sendMsg.value) return true

      let item = sendItems[j]
      const liveMaxUnits = effectiveAutoSendMaxUnits.value
      if (liveMaxUnits > 0 && !isEmoteId(item.text) && getDanmakuUnits(item.text) > liveMaxUnits) {
        const resplit = trimDanmakuByUnits(item.text, liveMaxUnits).filter(c => c.trim())
        if (resplit.length === 0) continue
        const nextItems = resplit.map(chunk => ({
          text: chunk,
          replacedFrom: resplit.length === 1 ? item.replacedFrom : undefined,
        }))
        sendItems.splice(j, 1, ...nextItems)
        item = nextItems[0]
      }
      const { text: message, replacedFrom } = item

      // Skip unsendable emotes client-side: B站 rejects locked ones and echoes cross-room IDs as raw text.
      const skipped = formatEmoteReject(message, label('自动表情'))
      if (skipped) {
        appendLog(skipped)
      } else {
        if (enableRandomColor) await setRandomDanmakuColor(roomId, csrfToken)
        const result = await enqueueDanmaku(
          message,
          roomId,
          csrfToken,
          SendPriority.AUTO,
          'loop',
          () => !signal.aborted
        )
        const displayMsg = replacedFrom ? `${replacedFrom} → ${message}` : message
        appendLog(result, label(result.isEmoticon ? '自动表情' : '自动'), displayMsg)
      }
      if (!(await pace())) return false
    }
  }
  return true
}

/** Main loop: auto-send (独轮车), room init, danmaku config, message sending. */
export async function loop(): Promise<void> {
  let count = 0

  let roomId = cachedRoomId.value
  if (roomId === null) {
    try {
      roomId = await ensureRoomId()

      await waitForWbiKeys()
      if (cachedWbiKeys) {
        try {
          const configQuery = encodeWbi(
            {
              room_id: String(cachedRoomId.value),
              web_location: getSpmPrefix(),
            },
            cachedWbiKeys
          )
          const configResp: DanmakuConfigResponse = await fetch(`${BASE_URL.BILIBILI_GET_DM_CONFIG}?${configQuery}`, {
            method: 'GET',
            credentials: 'include',
          }).then(r => r.json())

          if (configResp?.data?.group) {
            const colors: string[] = []
            for (const group of configResp.data.group) {
              for (const color of group.color) {
                if (color.status === 1) colors.push(`0x${color.color_hex}`)
              }
            }
            if (colors.length > 0) {
              availableDanmakuColors.value = colors
              console.log('[LAPLACE Chatterbox] Available colors:', colors)
            }
          }
        } catch {
          // non-critical
        }
      }

      await fetchEmoticons(roomId).catch(() => {})

      if (forceScrollDanmaku.value) {
        const initCsrfToken = getCsrfToken()
        if (initCsrfToken) await setDanmakuMode(roomId, initCsrfToken, '1')
      }
    } catch (err) {
      appendLog(`❌ 获取房间ID失败: ${errorMessage(err)}`)
      await new Promise(r => setTimeout(r, 5000))
      return
    }
  }

  let capLookupRoomId: number | null = null
  let capLookupInFlight = false
  let capLookupRetryAfter = 0
  const csrfToken = getCsrfToken()

  while (true) {
    const activeRoomId = cachedRoomId.value
    if (activeRoomId !== null) roomId = activeRoomId
    if (capLookupRoomId !== roomId) {
      capLookupRoomId = roomId
      capLookupInFlight = false
      capLookupRetryAfter = 0
    }
    if (roomDanmakuUnits.value === null && !capLookupInFlight && Date.now() >= capLookupRetryAfter && getCsrfToken()) {
      const lookupRoomId = roomId
      capLookupInFlight = true
      void fetchDanmakuMaxLength(lookupRoomId)
        .catch(() => {})
        .finally(() => {
          if (capLookupRoomId === lookupRoomId) {
            capLookupInFlight = false
            capLookupRetryAfter = Date.now() + CAP_LOOKUP_RETRY_MS
          }
        })
    }

    if (!sendMsg.value) {
      count = 0
      await new Promise(r => setTimeout(r, 1000))
      continue
    }

    const currentTemplate = msgTemplates.value[activeTemplateIndex.value] ?? ''
    if (!currentTemplate.trim()) {
      stopLoop('⚠️ 当前模板为空，已自动停止运行')
      continue
    }
    const yolo = autoSendYolo.value
    // Loud bail, not a silent fallback to unpolished text: the user opted into polish. Per-segment failures recover.
    if (yolo && !isLlmReady('autoSend')) {
      stopLoop('❌ 独轮车 YOLO 模式已开启，但 LLM 配置不完整，已自动停止运行')
      continue
    }

    const randomCharToInsert = randomChar.value ? invisibleChar.value : undefined
    const maxUnits = effectiveAutoSendMaxUnits.value
    const tasks = currentTemplate.split('\n').flatMap((line): SendTask[] => {
      const trimmed = line.trim()
      if (!trimmed) return []
      return yolo && !isEmoteId(trimmed)
        ? processDanmakuMessages(trimmed, maxUnits)
        : toSendItems(trimmed, maxUnits, randomCharToInsert)
    })
    if (tasks.length === 0) {
      stopLoop('⚠️ 当前模板替换后为空，已自动停止运行')
      continue
    }

    currentAbort = new AbortController()
    const completed = await sendRound(tasks, roomId, csrfToken ?? '', randomCharToInsert, currentAbort.signal)
    currentAbort = null
    if (completed) appendLog(`🔵第 ${++count} 轮发送完成`)
  }
}
