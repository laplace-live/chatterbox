/** Raw-WebSocket session lifecycle shared by the Deepgram, ElevenLabs and Gladia engines; capture starts on open. */

import type { SttEngine, SttEngineEventHandler } from './types'

import { createCaptureHandle } from './capture-handle'
import { toError } from './normalize'

interface Deadline {
  ms: number
  error: string
}

interface Drain {
  /** Sent on `stop()`; `undefined` closes the socket at once instead. */
  message: () => object | undefined
  ms: number
  /** Fails the session once `ms` passes; without it the session finishes cleanly. */
  error?: string
}

export interface SocketEngineSpec {
  deviceId: string
  /** Fails the session unless the socket opens within this long of `start()`. */
  startup?: Deadline
  /** Socket address, after any token mint or session setup; `signal` aborts once the session ends. */
  connect: (signal: AbortSignal) => Promise<{ url: string; protocols?: string[] }>
  /** Called only for frames that go out on the open socket. */
  encodeFrame: (frame: Int16Array<ArrayBuffer>) => string | Int16Array<ArrayBuffer>
  /** Handles one parsed JSON text frame; `draining` once `stop()` sent the drain message. */
  onMessage: (
    message: unknown,
    controls: { finish: () => void; fail: (err: unknown) => void; draining: boolean }
  ) => void
  /** Error a server close fails the session with; `undefined` (or no callback) finishes it cleanly. */
  closeError?: (close: { code: number; opened: boolean; stopping: boolean }) => Error | undefined
  /** Keeps the socket open after `stop()` for the server's last results; without it the socket closes at once. */
  drain?: Drain
}

/** `fetch` a JSON body, mapping transport, HTTP and parse failures to readable errors; `label` names the body. */
export async function fetchJson(url: string, init: RequestInit, label: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch (err) {
    // CORS rejection / DNS / network failures surface here as a TypeError.
    throw new Error(`网络请求失败：${toError(err).message}`)
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status} ${res.statusText}${text ? `：${text.slice(0, 200)}` : ''}`)
  }
  try {
    return await res.json()
  } catch (err) {
    throw new Error(`${label}不是合法 JSON：${toError(err).message}`)
  }
}

export function createSocketEngine(spec: SocketEngineSpec, onEvent: SttEngineEventHandler): SttEngine {
  let settled = false
  let stopping = false
  let draining = false
  let opened = false
  let ws: WebSocket | null = null
  // Startup deadline until the socket opens, then the drain deadline after `stop()`.
  let timer: ReturnType<typeof setTimeout> | undefined
  const connectAbort = new AbortController()
  const capture = createCaptureHandle({
    deviceId: spec.deviceId,
    onFrame: frame => {
      if (!stopping && ws?.readyState === WebSocket.OPEN) ws.send(spec.encodeFrame(frame))
    },
  })

  /** Release everything once; false when the session had already ended. */
  const settle = (): boolean => {
    if (settled) return false
    settled = true
    capture.stop()
    connectAbort.abort()
    clearTimeout(timer)
    try {
      ws?.close()
    } catch {}
    return true
  }

  const finish = (): void => {
    if (settle()) onEvent({ type: 'finished' })
  }

  const fail = (err: unknown): void => {
    if (settle()) onEvent({ type: 'error', error: toError(err) })
  }

  const open = (url: string, protocols?: string[]): void => {
    const socket = new WebSocket(url, protocols)
    ws = socket
    socket.onopen = () => {
      clearTimeout(timer)
      opened = true
      if (settled || stopping) {
        socket.close()
        return
      }
      onEvent({ type: 'connected' })
      capture.start(fail)
    }
    socket.onmessage = event => {
      if (settled || typeof event.data !== 'string') return
      let message: unknown
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      spec.onMessage(message, { finish, fail, draining })
    }
    socket.onerror = () => fail(new Error('WebSocket 连接错误'))
    socket.onclose = event => {
      if (settled) return
      const error = spec.closeError?.({ code: event.code, opened, stopping })
      if (error) fail(error)
      else finish()
    }
  }

  const start = (): void => {
    const { startup } = spec
    if (startup) timer = setTimeout(() => fail(new Error(startup.error)), startup.ms)
    void (async () => {
      try {
        const { url, protocols } = await spec.connect(connectAbort.signal)
        if (!settled) open(url, protocols)
      } catch (err) {
        fail(err)
      }
    })()
  }

  const stop = async (): Promise<void> => {
    if (settled || stopping) return
    stopping = true
    capture.stop()
    // No audio went out yet, and closing a still-connecting socket fires `error`.
    if (!opened) {
      finish()
      return
    }
    const { drain } = spec
    const message = drain?.message()
    if (!drain || !message) {
      try {
        ws?.close()
      } catch {}
      return
    }
    try {
      ws?.send(JSON.stringify(message))
    } catch (err) {
      fail(err)
      return
    }
    draining = true
    const { error } = drain
    timer = setTimeout(() => (error === undefined ? finish() : fail(new Error(error))), drain.ms)
  }

  return {
    start,
    stop,
    cancel: () => {
      settle()
    },
  }
}
