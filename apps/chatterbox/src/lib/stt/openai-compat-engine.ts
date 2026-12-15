/**
 * OpenAI-compatible batch STT (self-hosted Whisper, Groq, OpenAI…): a VAD segmenter cuts capture on silence and each
 * segment uploads as a WAV, one request in flight so transcripts stay in order. Every chunk is final.
 */

import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { STT_STOP_TIMEOUT_MS } from '../const'
import { createCaptureHandle } from './capture-handle'
import { isWhisperHallucination, toError } from './normalize'
import { transcribeSegment } from './openai-compat-transcribe'
import { PCM_SAMPLE_RATE } from './pcm-capture'
import { createVadSegmenter } from './vad-segmenter'

/** Backlog bound: a server that can't keep up drops old audio rather than growing lag forever. */
const MAX_PENDING_SEGMENTS = 4
/** HTTP failures tolerated in a row before the session gives up. */
const MAX_CONSECUTIVE_FAILURES = 3
/** How long `stop()` waits for queued segments so the last words still land; derived to stay under the tab's force-cancel. */
const DRAIN_TIMEOUT_MS = STT_STOP_TIMEOUT_MS - 2_000
const DRAIN_POLL_MS = 100

export function createOpenAiCompatEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  // The tab gates start on a non-empty base URL; missing here is a plumbing bug — fail loudly, never default silently.
  const baseUrl = params.baseUrl ?? ''
  let settled = false
  let processing = false
  let consecutiveFailures = 0
  const queue: Int16Array[] = []
  // Ends the session's in-flight upload; the server may still finish, but the result is dropped.
  const requestAbort = new AbortController()

  /** Release everything once; false when the session had already ended. */
  const settle = (): boolean => {
    if (settled) return false
    settled = true
    queue.length = 0
    capture.stop()
    requestAbort.abort()
    return true
  }

  const finish = (): void => {
    if (settle()) onEvent({ type: 'finished' })
  }

  const fail = (err: unknown): void => {
    if (settle()) onEvent({ type: 'error', error: toError(err) })
  }

  const pump = async (): Promise<void> => {
    if (processing || settled) return
    const segment = queue.shift()
    if (!segment) return

    processing = true
    try {
      const result = await transcribeSegment(
        {
          baseUrl,
          apiKey: params.apiKey,
          model: params.model,
          language: params.languageHints[0] ?? '',
          samples: segment,
          sampleRate: PCM_SAMPLE_RATE,
          translation: params.translation,
          translationApi: params.translationApi,
        },
        requestAbort.signal
      )
      if (settled) return

      if (result.ok) {
        consecutiveFailures = 0
        // Collapse whisper.cpp's '\n' joins, but keep Whisper's leading space so consecutive English finals don't glue in the buffer.
        const text = result.text.replace(/\s+/g, ' ').trimEnd()
        if (text && !isWhisperHallucination(text)) {
          onEvent({
            type: 'transcript',
            chunks: [
              {
                text: params.translation ? `${text} ` : text,
                isFinal: true,
                kind: params.translation ? 'translation' : 'original',
              },
            ],
          })
          onEvent({ type: 'endpoint' })
        }
      } else if (result.unreachable) {
        fail(new Error(result.message))
        return
      } else {
        consecutiveFailures++
        console.warn('[chatterbox] 语音识别请求失败:', result.message)
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          fail(new Error(`语音识别连续失败 ${MAX_CONSECUTIVE_FAILURES} 次：${result.message}`))
          return
        }
      }
    } catch (err) {
      fail(err)
      return
    } finally {
      processing = false
    }
    void pump()
  }

  const segmenter = createVadSegmenter(PCM_SAMPLE_RATE, segment => {
    if (settled) return
    queue.push(segment)
    while (queue.length > MAX_PENDING_SEGMENTS) {
      queue.shift()
      console.warn('[chatterbox] 语音识别积压，已丢弃最早的语音片段')
    }
    void pump()
  })

  const capture = createCaptureHandle({
    deviceId: params.audioDeviceId,
    onFrame: frame => {
      if (!settled) segmenter.push(frame)
    },
  })

  const start = (): void => {
    if (params.translation && params.translation.targetLanguage !== 'en') {
      fail(new Error('Whisper 仅支持翻译为英语'))
      return
    }
    if (!baseUrl) {
      fail(new Error('未配置服务地址'))
      return
    }
    capture.start(fail, () => onEvent({ type: 'connected' }))
  }

  const stop = async (): Promise<void> => {
    if (settled) return
    capture.stop()
    // Flush the open segment, then let the queue drain so the last sentence isn't lost.
    segmenter.flush()
    void pump()
    // Wall-clock deadline: background tabs clamp timers to ≥1 s, which would stretch a poll-counted budget past the watchdog.
    const deadline = Date.now() + DRAIN_TIMEOUT_MS
    while (!settled && (processing || queue.length > 0) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, DRAIN_POLL_MS))
    }
    finish()
  }

  return {
    start,
    stop,
    cancel: () => {
      settle()
    },
  }
}
