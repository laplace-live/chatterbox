/** OpenAI-compatible LLM client helpers. */

import { GITHUB_URL, PROJECT_NAME } from './const'
import { gmFetch } from './gm-fetch'
import { errorMessage, isRecord, readPath, readStringField } from './utils'

/** Per-token pricing from the /models endpoint; raw strings, not coerced. */
export interface LlmModelPricing {
  /** USD per prompt (input) token. */
  prompt?: string
  /** USD per completion (output) token. */
  completion?: string
}

export interface LlmModel {
  /** Model id used in chat-completions requests. */
  id: string
  /** Friendly display name when provided; UI falls back to `id` when missing. */
  name?: string
  /** Per-token pricing when the API exposes it. */
  pricing?: LlmModelPricing
  /** Input modalities from OpenRouter-style `architecture.input_modalities`, e.g. ['text', 'image']. */
  inputModalities?: string[]
}

/** Whether `modelId`'s cached entry lists input modalities without 'image'; false when unknown. */
export function modelRejectsImages(models: readonly LlmModel[], modelId: string): boolean {
  const modalities = models.find(model => model.id === modelId)?.inputModalities
  return !!modalities?.length && !modalities.includes('image')
}

/** Format per-token pricing as a compact USD-per-1M string; null when nothing usable. */
export function formatLlmPricing(p: LlmModelPricing | undefined): string | null {
  if (!p) return null
  const prompt = p.prompt !== undefined ? Number(p.prompt) : null
  const completion = p.completion !== undefined ? Number(p.completion) : null
  const validPrompt = prompt !== null && Number.isFinite(prompt)
  const validCompletion = completion !== null && Number.isFinite(completion)
  if (!validPrompt && !validCompletion) return null
  // All-zero pricing means free.
  if ((prompt ?? 0) === 0 && (completion ?? 0) === 0) return '免费'
  const fmt = (n: number) => `$${parseFloat((n * 1_000_000).toFixed(4))}`
  const parts: string[] = []
  if (validPrompt) parts.push(`输入 ${fmt(prompt)}`)
  if (validCompletion) parts.push(`输出 ${fmt(completion)}`)
  return `${parts.join(' · ')} / 1M tokens`
}

/** Model lists are small; this mostly bounds a pending @connect prompt. */
const MODELS_TIMEOUT_MS = 30_000
/** Backstop for callers without their own deadline; generous so slow reasoning models still finish. */
const CHAT_TIMEOUT_MS = 120_000

/** The typed base without trailing slashes (`/v1` is deliberately not auto-added or stripped), once base and key are filled in. */
function connectionBase(base: string, apiKey: string): string {
  const trimmed = base.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('请填写 API 地址')
  if (!apiKey.trim()) throw new Error('请填写 API Key')
  return trimmed
}

function parsePricing(raw: unknown): LlmModelPricing | undefined {
  const prompt = readStringField(raw, 'prompt')
  const completion = readStringField(raw, 'completion')
  if (prompt === undefined && completion === undefined) return undefined
  return { ...(prompt !== undefined && { prompt }), ...(completion !== undefined && { completion }) }
}

function parseInputModalities(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const modalities = raw.flatMap((entry: unknown) => (typeof entry === 'string' && entry.trim() ? [entry.trim()] : []))
  return modalities.length > 0 ? modalities : undefined
}

/** Request `${base}${route}` (POST when `body` is given) and parse the JSON reply; throws user-readable Errors, AbortError untouched. */
async function requestJson(
  base: string,
  route: string,
  apiKey: string,
  { body, signal, timeout }: { body?: object; signal?: AbortSignal; timeout: number }
): Promise<unknown> {
  let url: string
  try {
    url = new URL(`${base}${route}`).toString()
  } catch {
    throw new Error('API 地址格式无效')
  }
  const payload = body && JSON.stringify(body)

  let res: Response
  try {
    res = await gmFetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json' }),
        'HTTP-Referer': GITHUB_URL,
        'X-Title': PROJECT_NAME,
        'X-OpenRouter-Title': PROJECT_NAME,
        'X-OpenRouter-Categories': 'roleplay',
      },
      body: payload,
      signal,
      timeout,
    })
  } catch (err) {
    // AbortError is a DOMException; let it propagate so callers see "cancelled" not "network died".
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    if (err instanceof DOMException && err.name === 'TimeoutError' && !signal?.aborted) {
      throw new Error(`请求超时（${timeout / 1000} 秒）`)
    }
    // DNS / network failures and a denied @connect prompt surface as a TypeError.
    throw new Error(`网络请求失败：${errorMessage(err)}`)
  }

  if (!res.ok) {
    // A body read error leaves just the status.
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`)
  }

  try {
    return await res.json()
  } catch (err) {
    throw new Error(`返回内容不是合法 JSON：${errorMessage(err)}`)
  }
}

/** GET `${base}/models` and return the sorted model list; throws Error with user-readable message. */
export async function fetchLlmModels(base: string, apiKey: string): Promise<LlmModel[]> {
  const json = await requestJson(connectionBase(base, apiKey), '/models', apiKey, { timeout: MODELS_TIMEOUT_MS })
  // OpenAI shape: { object: "list", data: [{ id, ... }] }.
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new Error('返回数据缺少 data 数组')
  }
  const data: unknown[] = json.data
  const models: LlmModel[] = []
  const seen = new Set<string>()
  for (const entry of data) {
    const id = readStringField(entry, 'id')?.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const model: LlmModel = { id }
    const name = readStringField(entry, 'name')?.trim()
    if (name && name !== id) model.name = name
    const pricing = parsePricing(readPath(entry, 'pricing'))
    if (pricing) model.pricing = pricing
    const inputModalities = parseInputModalities(readPath(entry, 'architecture', 'input_modalities'))
    if (inputModalities) model.inputModalities = inputModalities
    models.push(model)
  }
  if (models.length === 0) throw new Error('返回模型列表为空')

  // Stable order by id so the dropdown doesn't reshuffle between refreshes.
  models.sort((a, b) => a.id.localeCompare(b.id))
  return models
}

/** One OpenAI-style multimodal content part. */
export type LlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
  | { type: 'video_url'; video_url: { url: string } }

/** One OpenAI-style chat message; only `role` + `content` are used. */
export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant'
  /** Plain text, or parts for multimodal input. */
  content: string | LlmContentPart[]
}

/** OpenAI-style structured-output directive; vendor support varies, so still instruct JSON in the system prompt and parse defensively. */
export type ChatCompletionResponseFormat =
  | { type: 'json_object' }
  | {
      type: 'json_schema'
      json_schema: {
        /** Schema identifier; required by OpenAI, ignored by tolerant implementations. */
        name: string
        /** Reject unknown properties; call sites default to true to fail loudly. */
        strict?: boolean
        /** JSON Schema body (the subset OpenAI accepts). */
        schema: unknown
      }
    }

export interface ChatCompletionOptions {
  base: string
  apiKey: string
  model: string
  messages: LlmChatMessage[]
  /** Sampling temperature; defaults to 0.7. */
  temperature?: number
  /** Cap on response length; unset means the model's default. */
  maxTokens?: number
  /** Structured-output directive forwarded as `response_format`; parse defensively regardless. */
  responseFormat?: ChatCompletionResponseFormat
  /** Abort signal to cancel in-flight requests. */
  signal?: AbortSignal
  /** Receives `usage.prompt_tokens` when the response reports it. */
  onPromptTokens?: (tokens: number) => void
}

/** Which media an HTTP 4xx rejection of the input blames ('video' wins; 'payload' = any other 413); null otherwise or for response_format errors. */
export function classifyMediaRejection(err: unknown): 'video' | 'image' | 'payload' | null {
  if (!(err instanceof Error)) return null
  // Only statuses that refuse the input itself: a 429, 401, 402 or 403 can name a "vision" model yet says nothing about support.
  // Anchored: a 5xx body can quote an upstream 4xx.
  const status = /^HTTP (400|404|413|415|422)\b/.exec(err.message)?.[1]
  if (!status) return null
  const text = err.message.toLowerCase()
  if (text.includes('response_format')) return null
  if (text.includes('video')) return 'video'
  // A too-large image is still a supported one.
  if (status === '413') return 'payload'
  return /image|vision|multi-?modal/.test(text) ? 'image' : null
}

/** Whether an error signals exhausted quota or rate limiting (429/402, or quota/balance wording on 400/403). */
export function isQuotaExhaustedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const status = /^HTTP (\d{3})\b/.exec(err.message)?.[1]
  if (status === '429' || status === '402') return true
  if (status === '400' || status === '403') {
    return /insufficient[_\s-]?quota|resource[_\s-]?exhausted|\bquota\b|\bcredits?\b|\bbalance\b|rate[_\s-]?limit/i.test(
      err.message
    )
  }
  return false
}

/** POST `${base}/chat/completions` without streaming and return the first choice's `content`; throws user-readable Errors, AbortError untouched. */
export async function chatCompletion(opts: ChatCompletionOptions): Promise<string> {
  const base = connectionBase(opts.base, opts.apiKey)
  if (!opts.model.trim()) throw new Error('请选择模型')
  if (opts.messages.length === 0) throw new Error('消息内容不能为空')
  // `stream: false` is explicit to defeat proxies/vendors that default to streaming.
  const body = {
    model: opts.model.trim(),
    messages: opts.messages,
    temperature: opts.temperature ?? 0.7,
    stream: false,
    ...(opts.maxTokens !== undefined && { max_tokens: opts.maxTokens }),
    ...(opts.responseFormat && { response_format: opts.responseFormat }),
  }
  const json = await requestJson(base, '/chat/completions', opts.apiKey, {
    body,
    signal: opts.signal,
    timeout: CHAT_TIMEOUT_MS,
  })

  const promptTokens = readPath(json, 'usage', 'prompt_tokens')
  if (typeof promptTokens === 'number') opts.onPromptTokens?.(promptTokens)

  // OpenAI shape: { choices: [{ message: { role, content } }] }; empty choices (e.g. filtered) is an error.
  const choices = readPath(json, 'choices')
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('返回数据缺少 choices 数组')
  }
  // An empty reply comes back as '' so callers can treat it as a refusal rather than an error.
  const content = readStringField(readPath(choices[0], 'message'), 'content')
  if (content === undefined) throw new Error('返回数据缺少 content 字段')
  return content
}
