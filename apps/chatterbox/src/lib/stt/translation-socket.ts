import type { SttEngine, SttEngineEventHandler } from './types'

import { STT_STOP_TIMEOUT_MS, WEB_AUDIO_DEVICE_ID } from '../const'
import { createCaptureHandle } from './capture-handle'
import { toError } from './normalize'

interface TranslationSocketControls {
  /** The server accepted the session: start capture. */
  ready: () => void
  finish: () => void
  fail: (error: Error) => void
}

export interface TranslationSocketConfig {
  deviceId: string
  sampleRate: number
  connect: (signal: AbortSignal) => Promise<{ url: string; protocols?: string[] }>
  audio: (frame: Int16Array<ArrayBuffer>) => unknown
  onMessage: (value: unknown, controls: TranslationSocketControls) => void
  stopMessage: unknown
}

const CONNECT_TIMEOUT_MS = 15_000
const DRAIN_TIMEOUT_MS = STT_STOP_TIMEOUT_MS - 1000
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024

/** Capture and drain a translation session without dropping its final text. */
export function createTranslationSocket(config: TranslationSocketConfig, onEvent: SttEngineEventHandler): SttEngine {
  const decoder = new TextDecoder()
  const controller = new AbortController()
  let socket: WebSocket | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false
  let stopping = false
  let ready = false
  let capturing = false
  let resolveStopped = () => {}
  const stopped = new Promise<void>(resolve => {
    resolveStopped = resolve
  })

  /** Release everything once; false when the session had already ended. */
  const settle = (): boolean => {
    if (settled) return false
    settled = true
    clearTimeout(timer)
    controller.abort()
    capture.stop()
    try {
      socket?.close()
    } catch {}
    resolveStopped()
    return true
  }

  const finish = () => {
    if (settle()) onEvent({ type: 'finished' })
  }

  const fail = (error: unknown) => {
    if (settle()) onEvent({ type: 'error', error: toError(error) })
  }

  const send = (value: unknown) => {
    if (settled || socket?.readyState !== WebSocket.OPEN) return
    try {
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) throw new Error('同传连接发送积压，请重新连接')
      socket.send(JSON.stringify(value))
    } catch (error) {
      fail(error)
    }
  }

  const capture = createCaptureHandle({
    deviceId: config.deviceId,
    sampleRate: config.sampleRate,
    frameSamples: config.sampleRate / 10,
    onFrame: frame => {
      if (!stopping) send(config.audio(frame))
    },
  })

  const beginCapture = () => {
    if (settled || stopping || ready) return
    ready = true
    capture.start(fail, () => {
      capturing = true
      clearTimeout(timer)
      onEvent({ type: 'connected' })
    })
  }

  const start = () => {
    const captureTimeoutMessage =
      config.deviceId === WEB_AUDIO_DEVICE_ID ? '同传网页音源启动超时' : '同传麦克风启动超时'
    timer = setTimeout(() => fail(new Error(ready ? captureTimeoutMessage : '同传服务连接超时')), CONNECT_TIMEOUT_MS)
    void config
      .connect(controller.signal)
      .then(connection => {
        if (settled) return
        const ws = new WebSocket(connection.url, connection.protocols)
        socket = ws
        ws.binaryType = 'arraybuffer'
        ws.onmessage = event => {
          if (settled) return
          let value: unknown
          try {
            const raw = event.data instanceof ArrayBuffer ? decoder.decode(event.data) : event.data
            if (typeof raw !== 'string') return
            value = JSON.parse(raw)
          } catch {
            return
          }
          try {
            config.onMessage(value, { ready: beginCapture, finish, fail })
          } catch (error) {
            fail(error)
          }
        }
        ws.onerror = () => fail(new Error('同传 WebSocket 连接失败'))
        ws.onclose = () => fail(new Error(stopping ? '同传连接在最终结果返回前关闭' : '同传连接意外关闭'))
      })
      .catch(fail)
  }

  const stop = () => {
    if (settled || stopping) return stopped
    stopping = true
    capture.stop()
    if (!capturing || socket?.readyState !== WebSocket.OPEN) {
      finish()
      return stopped
    }
    clearTimeout(timer)
    timer = setTimeout(() => fail(new Error('同传最终结果等待超时')), DRAIN_TIMEOUT_MS)
    send(config.stopMessage)
    return stopped
  }

  return {
    start,
    stop,
    cancel: () => {
      settle()
    },
  }
}
