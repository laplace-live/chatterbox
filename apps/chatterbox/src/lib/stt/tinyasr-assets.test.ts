import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { loadTinyAsrAsset } from './tinyasr-assets'
import { tinyAsrAssets, tinyAsrLanguageOf } from './tinyasr-models'

const content = new TextEncoder().encode('model weights '.repeat(1000))
const packed = Bun.gzipSync(content)
const asset = {
  url: 'https://mirror.test/models/zh.tzf.gz',
  bytes: packed.length,
  sha256: new Bun.CryptoHasher('sha256').update(content).digest('hex'),
}

const stored = new Map<string, Response>()
const hadCaches = 'caches' in globalThis
const realCaches: unknown = Reflect.get(globalThis, 'caches')
let served: () => Response
let fetches: string[]
let fetchSpy: { mockRestore: () => void }

beforeEach(() => {
  stored.clear()
  fetches = []
  served = () => new Response(packed)
  Reflect.set(globalThis, 'caches', {
    open: async () => ({
      match: async (key: string) => stored.get(key)?.clone(),
      put: async (key: string, response: Response) => void stored.set(key, response),
    }),
  })
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (url: string | URL | Request) => {
        fetches.push(String(url))
        return served()
      },
      { preconnect: () => {} }
    )
  )
})

afterEach(() => {
  fetchSpy.mockRestore()
  if (hadCaches) Reflect.set(globalThis, 'caches', realCaches)
  else Reflect.deleteProperty(globalThis, 'caches')
})

test('unpacks a download, reports its progress, and serves it from the cache afterwards, whatever the mirror', async () => {
  const progress: number[] = []
  const data = await loadTinyAsrAsset(asset, bytes => progress.push(bytes))
  expect(new Uint8Array(data)).toEqual(content)
  expect(progress[0]).toBe(0)
  expect(progress.at(-1)).toBe(packed.length)

  const cached = await loadTinyAsrAsset({ ...asset, url: 'https://huggingface.co/models/zh.tzf.gz' }, () => {
    throw new Error('progress on a cache hit')
  })
  expect(new Uint8Array(cached)).toEqual(content)
  expect(fetches).toEqual([asset.url])
})

test('refuses and never caches a file with the wrong hash', async () => {
  served = () => new Response(Bun.gzipSync(new TextEncoder().encode('something else')))
  await expect(loadTinyAsrAsset(asset, () => {})).rejects.toThrow('从 mirror.test 下载的模型文件校验失败')
  expect(stored.size).toBe(0)
})

test('gives up on a file that unpacks past any real model', async () => {
  served = () => new Response(Bun.gzipSync(new Uint8Array(65 * 1024 * 1024)))
  await expect(loadTinyAsrAsset(asset, () => {})).rejects.toThrow('无法从 mirror.test 下载模型文件：文件大小异常')
})

test('downloads again over a damaged cache entry', async () => {
  await loadTinyAsrAsset(asset, () => {})
  for (const key of stored.keys()) stored.set(key, new Response('damaged'))
  expect(new Uint8Array(await loadTinyAsrAsset(asset, () => {}))).toEqual(content)
  expect(fetches).toHaveLength(2)
})

test('names the host when a download fails', async () => {
  served = () => new Response('', { status: 404 })
  await expect(loadTinyAsrAsset(asset, () => {})).rejects.toThrow('无法从 mirror.test 下载模型文件：HTTP 404')
})

test('works without cache storage', async () => {
  Reflect.set(globalThis, 'caches', { open: () => Promise.reject(new DOMException('blocked', 'SecurityError')) })
  expect(new Uint8Array(await loadTinyAsrAsset(asset, () => {}))).toEqual(content)
})

test('a mirror replaces only the Hugging Face host; an unknown language falls back to the first', () => {
  const official = tinyAsrAssets('zh', '')
  const mirror = tinyAsrAssets('zh', ' https://mirror.test/ ')
  expect(official.model.url).toStartWith('https://huggingface.co/TelegramMessenger/TinyASR/resolve/')
  expect(mirror.model.url).toBe(official.model.url.replace('https://huggingface.co', 'https://mirror.test'))
  expect(mirror.wasm).toEqual(official.wasm)
  expect(tinyAsrLanguageOf('xx').value).toBe('zh-Hans')
})
