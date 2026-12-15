import { expect, test } from 'bun:test'

import type { TranscribeRequest } from './openai-compat-transcribe'

import { loadWithFakeGm } from '../../testing/fake-gm'

const segment: TranscribeRequest = {
  baseUrl: 'http://127.0.0.1:8080/v1/',
  apiKey: '',
  model: 'whisper-1',
  language: 'zh',
  samples: new Int16Array(160),
  sampleRate: 16_000,
}

const load = () =>
  loadWithFakeGm<typeof import('./openai-compat-transcribe')>(new URL('./openai-compat-transcribe.ts', import.meta.url))
const live = new AbortController().signal

test('uploads the segment as form data with cookies and reads the transcript', async () => {
  const stt = await load()
  const pending = stt.transcribeSegment(segment, live)
  const { options } = stt.requests[0]
  expect(options).toMatchObject({
    url: 'http://127.0.0.1:8080/v1/audio/transcriptions',
    anonymous: false,
    timeout: 60_000,
  })
  expect(options.headers?.authorization).toBeUndefined()
  if (!(options.data instanceof FormData)) throw new Error('expected a FormData body')
  expect(options.data.get('model')).toBe('whisper-1')
  expect(options.data.get('language')).toBe('zh')
  expect(options.data.get('file')).toBeInstanceOf(Blob)
  stt.requests[0].respond(200, JSON.stringify({ text: '你好' }))
  expect(await pending).toEqual({ ok: true, text: '你好' })
})

test('HTTP errors are retryable; transport failures mark the server unreachable', async () => {
  const stt = await load()
  const httpError = stt.transcribeSegment(segment, live)
  stt.requests[0].respond(500, 'model not loaded')
  expect(await httpError).toEqual({ ok: false, unreachable: false, message: 'HTTP 500：model not loaded' })
  const refused = stt.transcribeSegment(segment, live)
  stt.requests[1].fail()
  expect(await refused).toMatchObject({ ok: false, unreachable: true })
})

test("aborts (ours or the manager's) and timeouts settle without marking the server unreachable", async () => {
  const stt = await load()
  const controller = new AbortController()
  const aborted = stt.transcribeSegment(segment, controller.signal)
  controller.abort()
  expect(await aborted).toEqual({ ok: false, unreachable: false, message: '请求已中止' })
  expect(stt.requests[0].aborted).toBe(1)
  const timedOut = stt.transcribeSegment(segment, live)
  stt.requests[1].timeOut()
  expect(await timedOut).toEqual({ ok: false, unreachable: false, message: '请求超时（60 秒）' })
  const managerAborted = stt.transcribeSegment(segment, live)
  stt.requests[2].options.onabort?.()
  expect(await managerAborted).toEqual({ ok: false, unreachable: false, message: '请求已中止' })
})

test('OpenAI translation uses the translations endpoint without an input language field', async () => {
  const stt = await load()
  const pending = stt.transcribeSegment(
    { ...segment, translation: { targetLanguage: 'en' }, translationApi: 'openai' },
    live
  )
  const { options } = stt.requests[0]
  expect(options.url).toBe('http://127.0.0.1:8080/v1/audio/translations')
  if (!(options.data instanceof FormData)) throw new Error('expected a FormData body')
  expect(options.data.get('language')).toBeNull()
  expect(options.data.get('translate')).toBeNull()
  stt.requests[0].respond(200, JSON.stringify({ text: 'Hello' }))
  expect(await pending).toEqual({ ok: true, text: 'Hello' })
})

test('whisper.cpp translation uses the configured inference endpoint and an explicit flag', async () => {
  const stt = await load()
  const pending = stt.transcribeSegment(
    { ...segment, translation: { targetLanguage: 'en' }, translationApi: 'whisper-cpp' },
    live
  )
  const { options } = stt.requests[0]
  expect(options.url).toBe('http://127.0.0.1:8080/v1/audio/transcriptions')
  if (!(options.data instanceof FormData)) throw new Error('expected a FormData body')
  expect(options.data.get('language')).toBe('zh')
  expect(options.data.get('translate')).toBe('true')
  stt.requests[0].respond(200, JSON.stringify({ text: 'Hello' }))
  expect(await pending).toEqual({ ok: true, text: 'Hello' })
})

test('disabling whisper.cpp translation overrides a server started with --translate', async () => {
  const stt = await load()
  const pending = stt.transcribeSegment({ ...segment, translationApi: 'whisper-cpp' }, live)
  const { options } = stt.requests[0]
  if (!(options.data instanceof FormData)) throw new Error('expected a FormData body')
  expect(options.data.get('translate')).toBe('false')
  stt.requests[0].respond(200, JSON.stringify({ text: '你好' }))
  expect(await pending).toEqual({ ok: true, text: '你好' })
})

test('whisper.cpp automatic language detection overrides its server language default', async () => {
  const stt = await load()
  const pending = stt.transcribeSegment({ ...segment, language: '', translationApi: 'whisper-cpp' }, live)
  const { options } = stt.requests[0]
  if (!(options.data instanceof FormData)) throw new Error('expected a FormData body')
  expect(options.data.get('language')).toBe('auto')
  stt.requests[0].respond(200, JSON.stringify({ text: '你好' }))
  await pending
})
