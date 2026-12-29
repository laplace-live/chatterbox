import { expect, jest, test } from 'bun:test'
import { join } from 'node:path'

import type { CaptureState } from '../../testing/fake-pcm-capture'
import type { TinyAsrRequest, TinyAsrResponse } from './tinyasr.worker'
import type { SttEngineEvent } from './types'

import { bundle, importFresh } from '../../testing/bundle'
import { STT_STOP_TIMEOUT_MS } from '../const'

interface FakeWorker {
  requests: TinyAsrRequest[]
  terminated: boolean
  onmessage: (event: { data: TinyAsrResponse }) => void
  onerror: (event: { message: string }) => void
}

type Harness = typeof import('./tinyasr-engine') & {
  workers: FakeWorker[]
  captureState: CaptureState
  logLines: { value: string[] }
}

const entry = join(import.meta.dir, '__tinyasr-test-entry__.ts')
const worker = join(import.meta.dir, '__tinyasr-test-worker__.ts')
const code = await bundle(
  entry,
  {
    [entry]: `export { createTinyAsrEngine } from './tinyasr-engine'
      export { workers } from ${JSON.stringify(worker)}
      export { logLines } from '../log'
      export { captureState } from './pcm-capture'`,
    [worker]: `
      export const workers = []
      export default class {
        requests = []
        terminated = false
        constructor() { workers.push(this) }
        postMessage(request) { this.requests.push(request) }
        terminate() { this.terminated = true }
      }
    `,
  },
  [
    [/^\$$/, join(import.meta.dir, '../../testing/fake-gm-transport.ts')],
    [/\/pcm-capture$/, join(import.meta.dir, '../../testing/fake-pcm-capture.ts')],
    [/\?worker&inline$/, worker],
  ]
)
const tick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

async function start() {
  const mod = await importFresh<Harness>(code)
  const events: SttEngineEvent[] = []
  const engine = mod.createTinyAsrEngine(
    { apiKey: '', model: 'ja', audioDeviceId: '', languageHints: ['ja'], baseUrl: 'https://mirror.test' },
    event => events.push(event)
  )
  engine.start()
  const [fake] = mod.workers
  const respond = async (data: TinyAsrResponse) => {
    fake.onmessage({ data })
    await tick()
  }
  const speak = () => mod.captureState.options?.onFrame(new Int16Array(4096))
  return { ...mod, engine, events, worker: fake, respond, speak }
}

const commit = [{ type: 'commit', words: [{ text: 'こんばんは。.' }] }]
const transcript: SttEngineEvent = {
  type: 'transcript',
  chunks: [{ text: 'こんばんは。', isFinal: true, kind: 'original' }],
}

test('shows download progress and opens the microphone only once the model is ready', async () => {
  const { events, worker, respond, captureState } = await start()
  expect(worker.requests).toEqual([{ type: 'load', language: 'ja', baseUrl: 'https://mirror.test' }])
  await respond({ type: 'progress', received: 0, total: 40_000_000 })
  await respond({ type: 'progress', received: 10_000_000, total: 40_000_000 })
  await respond({ type: 'progress', received: 10_000_001, total: 40_000_000 })
  await respond({ type: 'progress', received: 40_000_000, total: 40_000_000 })
  expect(events).toEqual([
    { type: 'status', text: '正在加载模型…' },
    { type: 'status', text: '正在下载模型 0%（共 40 MB）…' },
    { type: 'status', text: '正在下载模型 25%（共 40 MB）…' },
    { type: 'status', text: '正在加载模型…' },
  ])
  expect(captureState.starts).toBe(0)

  await respond({ type: 'ready' })
  expect(captureState.starts).toBe(1)
  expect(events.at(-1)).toEqual({ type: 'connected' })
})

test('a finished sentence is a final chunk and an endpoint', async () => {
  const { events, worker, respond, speak } = await start()
  await respond({ type: 'ready' })
  speak()
  expect(worker.requests.at(-1)?.type).toBe('audio')
  await respond({ type: 'events', events: commit })
  expect(events.slice(-2)).toEqual([transcript, { type: 'endpoint' }])
})

test('stop keeps the last words, then ends the session', async () => {
  const { engine, events, worker, respond, captureState } = await start()
  await respond({ type: 'ready' })
  await engine.stop()
  expect(captureState.stops).toBe(1)
  expect(worker.requests.at(-1)).toEqual({ type: 'finish' })
  expect(events.at(-1)).toEqual({ type: 'connected' })
  await respond({ type: 'finished', events: commit })
  expect(events.slice(-3)).toEqual([transcript, { type: 'endpoint' }, { type: 'finished' }])
  expect(worker.terminated).toBe(true)
})

test('stop ends as finished before the tab gives up on a worker that is still catching up', async () => {
  const { engine, events, worker, respond } = await start()
  await respond({ type: 'ready' })
  jest.useFakeTimers()
  try {
    await engine.stop()
    jest.advanceTimersByTime(STT_STOP_TIMEOUT_MS - 1000)
  } finally {
    jest.useRealTimers()
  }
  expect(events.at(-1)).toEqual({ type: 'finished' })
  expect(worker.terminated).toBe(true)
})

test('cancelling a download ends the worker without events', async () => {
  const { engine, events, worker, respond, captureState } = await start()
  engine.cancel()
  expect(worker.terminated).toBe(true)
  await respond({ type: 'ready' })
  expect(captureState.starts).toBe(0)
  expect(events).toEqual([{ type: 'status', text: '正在加载模型…' }])
})

test('worker failures end the session once', async () => {
  const { events, worker, respond } = await start()
  await respond({ type: 'error', message: '无法从 mirror.test 下载模型文件：HTTP 404' })
  worker.onerror({ message: 'late' })
  expect(events.slice(1)).toEqual([{ type: 'error', error: new Error('无法从 mirror.test 下载模型文件：HTTP 404') }])
  expect(worker.terminated).toBe(true)
})

test('drops audio, with one warning, while the worker is about 10 s behind', async () => {
  const { worker, respond, speak, logLines } = await start()
  await respond({ type: 'ready' })
  const sent = () => worker.requests.filter(r => r.type === 'audio').length
  for (let i = 0; i < 45; i++) speak()
  expect(sent()).toBe(40)
  await respond({ type: 'events', events: [] })
  speak()
  speak()
  expect(sent()).toBe(41)
  expect(logLines.value).toEqual(['⚠️ TinyASR 识别速度跟不上，部分语音已跳过'])
})
