/** Downloads, verifies and caches TinyASR files; runs in the worker. */

import type { TinyAsrAsset } from './tinyasr-models'

import { errorMessage } from '../utils'

const CACHE_NAME = 'laplace-chatterbox-tinyasr'

async function hasHash(data: ArrayBuffer, sha256: string): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') === sha256
}

/** Null where storage is blocked, e.g. in a private window; the files then download every time. */
async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME)
  } catch {
    return null
  }
}

/**
 * The asset's unpacked bytes, from the cache or the network.
 * @param onProgress Called with the bytes received so far; never called on a cache hit.
 */
export async function loadTinyAsrAsset(
  asset: TinyAsrAsset,
  onProgress: (received: number) => void
): Promise<ArrayBuffer> {
  const cache = await openCache()
  // Keyed by content, so switching mirrors keeps the cache.
  const key = `https://tinyasr.invalid/${asset.sha256}`
  const cached = await (await cache?.match(key))?.arrayBuffer()
  if (cached && (await hasHash(cached, asset.sha256))) return cached

  const { host } = new URL(asset.url)
  let received = 0
  let data: ArrayBuffer
  onProgress(received)
  try {
    const response = await fetch(asset.url, { cache: 'no-store', credentials: 'omit' })
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          received += chunk.length
          onProgress(received)
          controller.enqueue(chunk)
        },
      })
    )
    const unpacked = asset.url.endsWith('.gz') ? counted.pipeThrough(new DecompressionStream('gzip')) : counted
    data = await new Response(unpacked).arrayBuffer()
  } catch (err) {
    throw new Error(`无法从 ${host} 下载模型文件：${errorMessage(err)}`)
  }
  if (!(await hasHash(data, asset.sha256))) throw new Error(`从 ${host} 下载的模型文件校验失败`)

  try {
    await cache?.put(key, new Response(data))
  } catch (err) {
    console.warn('[chatterbox] TinyASR 模型缓存失败:', err)
  }
  return data
}
