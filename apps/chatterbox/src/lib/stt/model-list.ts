/** STT model listing: Deepgram and Gemini through `gmFetch` (Deepgram's `/v1/models` sends no CORS headers), Soniox through `fetch`. */

import type { SttModelOption } from './types'

import { DEEPGRAM_API_BASE, SONIOX_API_BASE } from '../const'
import { gmFetch } from '../gm-fetch'
import { isRecord } from '../utils'
import { buildGeminiModelsUrl } from './gemini-url'
import { parseDeepgramModels, parseGeminiModels, parseSonioxModels, toError } from './normalize'

const REQUEST_TIMEOUT_MS = 15_000

/**
 * GET a model list, turning timeout, transport, HTTP and JSON failures into user-readable errors.
 * @throws {Error} with `emptyMessage` when `parse` finds no model.
 */
async function fetchModelList(
  url: string,
  headers: Record<string, string>,
  parse: (body: unknown) => SttModelOption[],
  emptyMessage: string
): Promise<SttModelOption[]> {
  let response: Response
  try {
    response = await gmFetch(url, { headers: { ...headers, Accept: 'application/json' }, timeout: REQUEST_TIMEOUT_MS })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new Error(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒）`)
    }
    throw new Error('网络请求失败')
  }
  const text = await response.text()
  if (!response.ok) {
    const detail = text ? `：${text.slice(0, 200)}` : ''
    throw new Error(`HTTP ${response.status} ${response.statusText}${detail}`)
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (err) {
    throw new Error(`返回内容不是合法 JSON：${toError(err).message}`)
  }
  const models = parse(body)
  if (models.length === 0) throw new Error(emptyMessage)
  return models
}

/** List Deepgram realtime STT models. */
export async function fetchDeepgramModels(apiKey: string): Promise<SttModelOption[]> {
  const key = apiKey.trim()
  if (!key) throw new Error('请填写 Deepgram API Key')
  return fetchModelList(
    `${DEEPGRAM_API_BASE}/models`,
    { Authorization: `Token ${key}` },
    parseDeepgramModels,
    '返回实时模型列表为空'
  )
}

/**
 * List Gemini Live transcription and translation models.
 * @param baseUrl Same API root the session connects through; '' = Google directly.
 */
export async function fetchGeminiModels(apiKey: string, baseUrl: string): Promise<SttModelOption[]> {
  const key = apiKey.trim()
  if (!key) throw new Error('请填写 Google AI Studio API Key')
  return fetchModelList(
    buildGeminiModelsUrl(baseUrl),
    { 'x-goog-api-key': key },
    parseGeminiModels,
    '返回列表中没有实时转录或翻译模型'
  )
}

/**
 * GET the Soniox models endpoint, returning real-time models sorted by id.
 *
 * @throws {Error} with a user-readable message the caller can show in a status line.
 */
export async function fetchSonioxModels(apiKey: string): Promise<SttModelOption[]> {
  if (!apiKey.trim()) throw new Error('请填写 API Key')

  let res: Response
  try {
    res = await fetch(`${SONIOX_API_BASE}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        Accept: 'application/json',
      },
    })
  } catch (err) {
    // CORS rejections and DNS/network failures both surface here as a generic TypeError.
    throw new Error(`网络请求失败：${toError(err).message}`)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`)
  }

  let json: unknown
  try {
    json = await res.json()
  } catch (err) {
    throw new Error(`返回内容不是合法 JSON：${toError(err).message}`)
  }

  if (!isRecord(json) || !Array.isArray(json.models)) {
    throw new Error('返回数据缺少 models 数组')
  }
  const models = parseSonioxModels(json)
  if (models.length === 0) throw new Error('返回实时模型列表为空')
  return models
}
