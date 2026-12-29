/** Runs one TinyASR session off the main thread. */

import { errorMessage } from '../utils'
import { loadTinyAsrAsset } from './tinyasr-assets'
import { type TinyAsrAsset, tinyAsrAssets, tinyAsrLanguageOf } from './tinyasr-models'
import { createTinyAsrSession, type TinyAsrSession } from './tinyasr-runtime'

export type TinyAsrRequest =
  | { type: 'load'; language: string | undefined; baseUrl: string }
  | { type: 'audio'; samples: Int16Array }
  | { type: 'finish' }

export type TinyAsrResponse =
  /** Bytes across the files being downloaded; not sent when all come from the cache. */
  | { type: 'progress'; received: number; total: number }
  | { type: 'ready' }
  /** Answers every `audio` request, with an empty array when nothing changed. */
  | { type: 'events'; json: string }
  | { type: 'finished'; json: string }
  | { type: 'error'; message: string }

const respond = (response: TinyAsrResponse): void => self.postMessage(response)

let session: TinyAsrSession | null = null

async function load(languageCode: string | undefined, baseUrl: string): Promise<void> {
  const { value: language, pack } = tinyAsrLanguageOf(languageCode)
  const assets = tinyAsrAssets(pack, baseUrl)
  const downloads = new Map<TinyAsrAsset, number>()
  const fetchAsset = (asset: TinyAsrAsset) =>
    loadTinyAsrAsset(asset, bytes => {
      downloads.set(asset, bytes)
      let received = 0
      let total = 0
      for (const [{ bytes: size }, done] of downloads) {
        received += done
        total += size
      }
      respond({ type: 'progress', received, total })
    })
  const [wasm, vad, model] = await Promise.all([assets.wasm, assets.vad, assets.model].map(fetchAsset))
  session = await createTinyAsrSession({ wasm, vad, model }, language)
  respond({ type: 'ready' })
}

self.onmessage = async ({ data }: MessageEvent<TinyAsrRequest>) => {
  try {
    if (data.type === 'load') await load(data.language, data.baseUrl)
    else if (data.type === 'audio') respond({ type: 'events', json: session?.push(data.samples) ?? '[]' })
    else respond({ type: 'finished', json: session?.finish() ?? '[]' })
  } catch (err) {
    respond({ type: 'error', message: errorMessage(err) })
  }
}
