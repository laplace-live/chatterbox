import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { join } from 'node:path'

import type { CaptureState } from '../../testing/fake-pcm-capture'
import type { SttEngineEvent, SttSessionParams } from './types'

import { bundle, importFresh } from '../../testing/bundle'
import { STT_STOP_TIMEOUT_MS, WEB_AUDIO_DEVICE_ID } from '../const'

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
  /** Sent frames, JSON text parsed. */
  sent: unknown[] = []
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

  send(data: unknown): void {
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  /** A server text frame; like a browser, dropped once the socket isn't open. */
  receive(message: unknown): void {
    if (this.readyState === FakeWebSocket.OPEN) this.onmessage?.({ data: JSON.stringify(message) })
  }

  close(code = 1000): void {
    if (this.readyState === FakeWebSocket.CONNECTING) {
      // Like a browser: closing before the handshake fails the connection, firing `error`, then an abnormal `close`.
      this.readyState = FakeWebSocket.CLOSING
      queueMicrotask(() => {
        this.readyState = FakeWebSocket.CLOSED
        this.onerror?.()
        this.onclose?.({ code: 1006 })
      })
      return
    }
    if (this.readyState !== FakeWebSocket.OPEN) return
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
  jest.useRealTimers()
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
      expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CONNECTING)
      await engine.stop()
      await tick()
      expect(events).toEqual([{ type: 'finished' }])
    }
  )
})

const deepgramResult = (transcript: string, isFinal: boolean) => ({
  type: 'Results',
  channel: { alternatives: [{ transcript }] },
  is_final: isFinal,
  speech_final: isFinal,
})

describe('Deepgram stop', () => {
  test('keeps the socket open after CloseStream for the final results until Deepgram closes it', async () => {
    const { engine, events } = await start('deepgram', false)
    const ws = FakeWebSocket.instances[0]
    ws.open()
    ws.receive(deepgramResult('今天', false))
    await engine.stop()
    expect(ws.sent).toEqual([{ type: 'CloseStream' }])
    expect(ws.readyState).toBe(FakeWebSocket.OPEN)

    ws.receive(deepgramResult('今天天气不错', true))
    ws.receive({ type: 'Metadata', request_id: 'r1', duration: 2.5, channels: 1 })
    ws.finishClose(1000)
    expect(events).toEqual([
      { type: 'connected' },
      { type: 'transcript', chunks: [{ text: '今天', isFinal: false, kind: 'original' }] },
      { type: 'transcript', chunks: [{ text: '今天天气不错', isFinal: true, kind: 'original' }] },
      { type: 'endpoint' },
      { type: 'finished' },
    ])
  })

  test('fails once Deepgram leaves the socket open past the stop deadline', async () => {
    jest.useFakeTimers()
    const { engine, events } = await start('deepgram', false)
    const ws = FakeWebSocket.instances[0]
    ws.open()
    await engine.stop()
    jest.advanceTimersByTime(STT_STOP_TIMEOUT_MS - 2001)
    expect(events).toEqual([{ type: 'connected' }])
    jest.advanceTimersByTime(1)
    expect(events.at(-1)).toEqual({ type: 'error', error: new Error('等待 Deepgram 最终结果超时') })
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED)
  })
})

const COMMIT = { message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 }
const AUDIO_CHUNK = { message_type: 'input_audio_chunk', audio_base_64: expect.any(String), sample_rate: 16000 }
const COMMIT_WAIT_MS = 3000

/** A captured frame, which the engine sends while the socket is open. */
const AUDIO = 'audio'

/** An open ElevenLabs session after `steps`: captured frames and server messages, in order. */
async function elevenLabsAfter(steps: unknown[]) {
  const session = await start('elevenlabs', false)
  const ws = FakeWebSocket.instances[0]
  ws.open()
  for (const step of steps) {
    if (step === AUDIO) session.h.captureState.options?.onFrame(new Int16Array(160))
    else ws.receive(step)
  }
  return { ...session, ws }
}

describe('ElevenLabs stop', () => {
  test('commits an outstanding partial and finishes on its committed transcript', async () => {
    const { engine, events, ws } = await elevenLabsAfter([
      { message_type: 'session_started', session_id: 's1' },
      AUDIO,
      { message_type: 'partial_transcript', text: '晚上好' },
    ])
    await engine.stop()
    expect(ws.sent).toEqual([AUDIO_CHUNK, COMMIT])
    expect(ws.readyState).toBe(FakeWebSocket.OPEN)

    ws.receive({ message_type: 'committed_transcript', text: '晚上好各位' })
    expect(events).toEqual([
      { type: 'connected' },
      { type: 'transcript', chunks: [{ text: '晚上好', isFinal: false, kind: 'original' }] },
      { type: 'transcript', chunks: [{ text: '晚上好各位', isFinal: true, kind: 'original' }] },
      { type: 'endpoint' },
      { type: 'finished' },
    ])
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED)
  })

  test('commits audio sent before any partial reply', async () => {
    const { engine, events, ws } = await elevenLabsAfter([AUDIO])
    await engine.stop()
    expect(ws.sent).toEqual([AUDIO_CHUNK, COMMIT])
    expect(ws.readyState).toBe(FakeWebSocket.OPEN)

    ws.receive({ message_type: 'committed_transcript', text: '晚上好' })
    expect(events).toEqual([
      { type: 'connected' },
      { type: 'transcript', chunks: [{ text: '晚上好', isFinal: true, kind: 'original' }] },
      { type: 'endpoint' },
      { type: 'finished' },
    ])
  })

  test('commits audio sent after the last committed transcript', async () => {
    const { engine, ws } = await elevenLabsAfter([
      AUDIO,
      { message_type: 'committed_transcript', text: '晚上好' },
      AUDIO,
    ])
    await engine.stop()
    expect(ws.sent.at(-1)).toEqual(COMMIT)
    expect(ws.readyState).toBe(FakeWebSocket.OPEN)
  })

  test('an empty committed transcript also ends the commit wait', async () => {
    const { engine, events, ws } = await elevenLabsAfter([AUDIO, { message_type: 'partial_transcript', text: '嗯' }])
    await engine.stop()
    expect(ws.readyState).toBe(FakeWebSocket.OPEN)
    ws.receive({ message_type: 'committed_transcript', text: '' })
    expect(events.at(-1)).toEqual({ type: 'finished' })
    expect(events.filter(ev => ev.type === 'transcript')).toHaveLength(1)
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED)
  })

  test('finishes cleanly when the commit answer never comes', async () => {
    jest.useFakeTimers()
    const { engine, events, ws } = await elevenLabsAfter([
      AUDIO,
      { message_type: 'partial_transcript', text: '晚上好' },
    ])
    await engine.stop()
    jest.advanceTimersByTime(COMMIT_WAIT_MS - 1)
    expect(events.at(-1)?.type).toBe('transcript')
    jest.advanceTimersByTime(1)
    expect(events.at(-1)).toEqual({ type: 'finished' })
    expect(events.some(ev => ev.type === 'error')).toBe(false)
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED)
  })

  const nothingUncommitted: [string, unknown[]][] = [
    ['no audio went out', []],
    [
      'a committed transcript followed every frame',
      [
        AUDIO,
        { message_type: 'partial_transcript', text: '晚上' },
        { message_type: 'committed_transcript', text: '晚上好' },
      ],
    ],
    ['an empty committed transcript followed every frame', [AUDIO, { message_type: 'committed_transcript', text: '' }]],
  ]

  test.each(nothingUncommitted)('closes at once without a commit when %s', async (_label, steps) => {
    const { engine, events, ws } = await elevenLabsAfter(steps)
    ws.deferClose = true
    await engine.stop()
    expect(ws.sent).toEqual(steps.filter(step => step === AUDIO).map(() => AUDIO_CHUNK))
    expect(ws.readyState).toBe(FakeWebSocket.CLOSING)
    ws.finishClose(1000)
    expect(events.at(-1)).toEqual({ type: 'finished' })
  })
})
