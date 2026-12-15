/** Soniox `SttEngine` — direct WebSocket realtime STT/translation over 16 kHz mono PCM16. */

import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { SONIOX_DEFAULT_MODEL, SONIOX_WS_URL, STT_STOP_TIMEOUT_MS } from '../const'
import { createCaptureHandle } from './capture-handle'
import { parseSonioxMessage, toError } from './normalize'
import { PCM_FRAME_SAMPLES, PCM_SAMPLE_RATE } from './pcm-capture'

const CONNECT_TIMEOUT_MS = 20_000
const STOP_GRACE_MS = STT_STOP_TIMEOUT_MS - 2000
const MAX_PREOPEN_FRAMES = Math.ceil(((CONNECT_TIMEOUT_MS / 1000) * PCM_SAMPLE_RATE) / PCM_FRAME_SAMPLES)

export function createSonioxEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  let settled = false
  let stopping = false
  let opened = false
  let hasNonFinal = false
  let ws: WebSocket | null = null
  // Connect deadline until the socket opens, then the stop grace period.
  let timer: ReturnType<typeof setTimeout> | undefined
  const preopenFrames: Int16Array<ArrayBuffer>[] = []
  let resolveStopped = () => {}
  const stopped = new Promise<void>(resolve => {
    resolveStopped = resolve
  })
  // Capture starts before the socket opens; audio is buffered until then.
  const capture = createCaptureHandle({
    deviceId: params.audioDeviceId,
    onFrame: frame => {
      if (settled || stopping) return
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(frame)
        return
      }
      preopenFrames.push(frame)
      if (preopenFrames.length > MAX_PREOPEN_FRAMES) preopenFrames.shift()
    },
  })

  /** Release everything once; false when the session had already ended. */
  const settle = (): boolean => {
    if (settled) return false
    settled = true
    clearTimeout(timer)
    capture.stop()
    preopenFrames.length = 0
    try {
      ws?.close()
    } catch {}
    resolveStopped()
    return true
  }

  const finish = (): void => {
    if (settle()) onEvent({ type: 'finished' })
  }

  const fail = (err: unknown): void => {
    if (settle()) onEvent({ type: 'error', error: toError(err) })
  }

  const openSocket = (): void => {
    timer = setTimeout(() => fail(new Error('Soniox 连接超时')), CONNECT_TIMEOUT_MS)

    try {
      // Auth via subprotocol (['soniox-api-key', key]) — no header, no CORS.
      const socket = new WebSocket(SONIOX_WS_URL, ['soniox-api-key', params.apiKey])
      ws = socket

      socket.onopen = () => {
        clearTimeout(timer)
        opened = true
        if (settled || stopping) {
          socket.close()
          return
        }
        socket.send(
          JSON.stringify({
            model: params.model || SONIOX_DEFAULT_MODEL,
            audio_format: 'pcm_s16le',
            sample_rate: PCM_SAMPLE_RATE,
            num_channels: 1,
            language_hints: params.languageHints,
            enable_endpoint_detection: true,
            // Range 0-3; level 1 is the mildest speedup without aggressively splitting utterances.
            endpoint_latency_adjustment_level: 1,
            ...(params.translation
              ? { translation: { type: 'one_way', target_language: params.translation.targetLanguage } }
              : {}),
          })
        )
        for (const frame of preopenFrames.splice(0)) socket.send(frame)
        onEvent({ type: 'connected' })
      }
      socket.onmessage = event => {
        if (settled || typeof event.data !== 'string') return
        let message: unknown
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        const parsed = parseSonioxMessage(message)
        if (!parsed) return
        if (parsed.error) {
          fail(new Error(parsed.error))
          return
        }
        if (parsed.chunks.length > 0 || (parsed.hasTokens && hasNonFinal)) {
          hasNonFinal = parsed.chunks.some(c => !c.isFinal)
          onEvent({ type: 'transcript', chunks: parsed.chunks })
        }
        if (parsed.endpoint) onEvent({ type: 'endpoint' })
        if (parsed.finished) finish()
      }
      socket.onclose = () => {
        if (!opened) fail(new Error('连接失败，请检查 Soniox API Key 或网络'))
        else fail(new Error(stopping ? 'Soniox 连接在返回最终结果前关闭' : 'Soniox 连接意外关闭'))
      }
    } catch (err) {
      fail(err)
    }
  }

  const stop = async (): Promise<void> => {
    if (settled) return
    if (stopping) return stopped
    stopping = true
    capture.stop()
    if (ws?.readyState !== WebSocket.OPEN) {
      finish()
      return
    }
    try {
      // Empty text frame signals graceful EOF; Soniox flushes final tokens and replies `{ finished: true }`.
      ws.send('')
    } catch (err) {
      fail(err)
      return
    }
    timer = setTimeout(() => fail(new Error('等待 Soniox 最终结果超时')), STOP_GRACE_MS)
    return stopped
  }

  return {
    start: () => capture.start(fail, openSocket),
    stop,
    cancel: () => {
      settle()
    },
  }
}
