/** On-device `SttEngine`: TinyASR (WebAssembly) in a worker, streaming 16 kHz mono PCM16 to it. */

import type { TinyAsrRequest, TinyAsrResponse } from './tinyasr.worker'
import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { STT_STOP_TIMEOUT_MS } from '../const'
import { appendLog } from '../log'
import { createCaptureHandle } from './capture-handle'
import { parseTinyAsrEvents, toError } from './normalize'
import { PCM_FRAME_SAMPLES, PCM_SAMPLE_RATE } from './pcm-capture'
import TinyAsrWorker from './tinyasr.worker?worker&inline'

/** Unanswered frames (10 s) past which new audio is dropped, so a slow machine can't lag ever further behind. */
const MAX_PENDING_FRAMES = Math.ceil((10 * PCM_SAMPLE_RATE) / PCM_FRAME_SAMPLES)
/** How long `stop()` lets the worker catch up; past it the session still ends as finished, so recognized text is sent. */
const STOP_GRACE_MS = STT_STOP_TIMEOUT_MS - 2000

export function createTinyAsrEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  let settled = false
  let ready = false
  let worker: Worker | null = null
  let pendingFrames = 0
  let warnedSlow = false
  let shownStatus = ''
  let stopTimer: ReturnType<typeof setTimeout> | undefined

  /** Release everything once; false when the session had already ended. */
  const settle = (): boolean => {
    if (settled) return false
    settled = true
    clearTimeout(stopTimer)
    capture.stop()
    worker?.terminate()
    return true
  }

  const finish = (): void => {
    if (settle()) onEvent({ type: 'finished' })
  }

  const fail = (err: unknown): void => {
    if (settle()) onEvent({ type: 'error', error: toError(err) })
  }

  const showStatus = (text: string): void => {
    if (text === shownStatus) return
    shownStatus = text
    onEvent({ type: 'status', text })
  }

  const post = (request: TinyAsrRequest, transfer: Transferable[] = []): void => worker?.postMessage(request, transfer)

  const capture = createCaptureHandle({
    deviceId: params.audioDeviceId,
    onFrame: samples => {
      if (settled) return
      if (pendingFrames >= MAX_PENDING_FRAMES) {
        if (!warnedSlow) appendLog('⚠️ TinyASR 识别速度跟不上，部分语音已跳过')
        warnedSlow = true
        return
      }
      pendingFrames++
      post({ type: 'audio', samples }, [samples.buffer])
    },
  })

  const emitTranscript = (events: unknown): void => {
    const { chunks, endpoint } = parseTinyAsrEvents(events)
    if (chunks.length > 0) onEvent({ type: 'transcript', chunks })
    if (endpoint) onEvent({ type: 'endpoint' })
  }

  const onResponse = (response: TinyAsrResponse): void => {
    if (settled) return
    switch (response.type) {
      case 'progress': {
        const { received, total } = response
        const percent = Math.floor((received / total) * 100)
        showStatus(percent < 100 ? `正在下载模型 ${percent}%（共 ${Math.round(total / 1e6)} MB）…` : '正在加载模型…')
        break
      }
      case 'ready':
        ready = true
        capture.start(fail, () => onEvent({ type: 'connected' }))
        break
      case 'events':
        pendingFrames--
        emitTranscript(response.events)
        break
      case 'finished':
        emitTranscript(response.events)
        finish()
        break
      case 'error':
        fail(new Error(response.message))
    }
  }

  return {
    start: () => {
      showStatus('正在加载模型…')
      try {
        worker = new TinyAsrWorker()
      } catch (err) {
        fail(err)
        return
      }
      worker.onmessage = ({ data }: MessageEvent<TinyAsrResponse>) => onResponse(data)
      worker.onerror = event => fail(new Error(event.message || '无法启动 TinyASR'))
      post({ type: 'load', language: params.languageHints[0], baseUrl: params.baseUrl ?? '' })
    },
    stop: async () => {
      if (settled) return
      capture.stop()
      // The worker answers queued audio first, so the last words still land.
      if (!ready) {
        finish()
        return
      }
      post({ type: 'finish' })
      stopTimer = setTimeout(finish, STOP_GRACE_MS)
    },
    cancel: () => {
      settle()
    },
  }
}
