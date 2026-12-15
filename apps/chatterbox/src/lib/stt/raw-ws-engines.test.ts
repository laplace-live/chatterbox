import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import type { CaptureState } from '../../testing/fake-pcm-capture'
import type { SttEngineEvent, SttSessionParams } from './types'

import { bundle, importFresh } from '../../testing/bundle'
import { WEB_AUDIO_DEVICE_ID } from '../const'

interface RawWsHarness {
  createDeepgramEngine: typeof import('./deepgram-engine').createDeepgramEngine
  createElevenLabsEngine: typeof import('./elevenlabs-engine').createElevenLabsEngine
  captureState: CaptureState
}

const entry = join(import.meta.dir, '__raw-ws-test-entry__.ts')
const code = await bundle(
  entry,
  {
    [entry]: `
      export { createDeepgramEngine } from './deepgram-engine'
      export { createElevenLabsEngine } from './elevenlabs-engine'
      export { captureState } from './pcm-capture'
    `,
  },
  [[/\/pcm-capture$/, join(import.meta.dir, '../../testing/fake-pcm-capture.ts')]]
)
const load = () => importFresh<RawWsHarness>(code)

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  deferClose = false
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null

  constructor(
    readonly url: string,
    readonly protocols?: string | string[]
  ) {
    FakeWebSocket.instances.push(this)
  }

  send(): void {}

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  close(code = 1000): void {
    if (this.deferClose) {
      this.readyState = FakeWebSocket.CLOSING
      return
    }
    this.finishClose(code)
  }

  finishClose(code = 1000): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code })
  }
}

const origWebSocket = globalThis.WebSocket
const origFetch = globalThis.fetch

beforeEach(() => {
  FakeWebSocket.instances = []
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  globalThis.fetch = (async () => Response.json({ token: 'el-token' })) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.WebSocket = origWebSocket
  globalThis.fetch = origFetch
})

const params: SttSessionParams = {
  apiKey: 'secret',
  model: '',
  audioDeviceId: WEB_AUDIO_DEVICE_ID,
  languageHints: ['zh'],
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/** Start a `provider` engine on a fresh harness; `gated` holds its capture start open like a pending mic prompt. */
async function start(provider: 'deepgram' | 'elevenlabs', gated: boolean) {
  const h = await load()
  h.captureState.rejectOnAbort = true
  if (gated) h.captureState.gate = new Promise<void>(() => {})
  const events: SttEngineEvent[] = []
  const create = provider === 'deepgram' ? h.createDeepgramEngine : h.createElevenLabsEngine
  const engine = create(params, ev => events.push(ev))
  engine.start()
  await tick()
  return { h, engine, events }
}

describe('Deepgram and ElevenLabs capture abort propagation', () => {
  test.each(['deepgram', 'elevenlabs'] as const)(
    '%s aborts pending startPcmCapture on stop without emitting AbortError while socket closes',
    async provider => {
      const { h, engine, events } = await start(provider, true)
      const ws = FakeWebSocket.instances[0]
      ws.deferClose = true
      ws.open()
      expect(h.captureState.starts).toBe(1)

      await engine.stop()
      await tick()
      expect(h.captureState.aborted).toBe(true)
      expect(events.some(ev => ev.type === 'error')).toBe(false)

      ws.finishClose(1000)
      expect(events.at(-1)).toEqual({ type: 'finished' })
      expect(events.some(ev => ev.type === 'error')).toBe(false)
    }
  )

  test.each(['deepgram', 'elevenlabs'] as const)('%s aborts pending startPcmCapture on cancel', async provider => {
    const { h, engine, events } = await start(provider, true)
    FakeWebSocket.instances[0].open()
    engine.cancel()
    await tick()
    expect(h.captureState.aborted).toBe(true)
    expect(events.some(ev => ev.type === 'error')).toBe(false)
  })

  test.each(['deepgram', 'elevenlabs'] as const)(
    '%s finishes cleanly without handshake error when stopped before socket opens',
    async provider => {
      const { engine, events } = await start(provider, false)
      await engine.stop()
      expect(events.at(-1)).toEqual({ type: 'finished' })
      expect(events.some(ev => ev.type === 'error')).toBe(false)
    }
  )
})
