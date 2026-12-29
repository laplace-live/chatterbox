/** Pure transcript mappers + response guards; no SDK/browser deps so Bun can import it. */

import type { SttChunk, SttModelOption } from './types'

import { isRecord, readField, readStringField } from '../utils'
import { translationCapabilities } from './capabilities'

/** Coerce a thrown value into an `Error`. */
export const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)))

/** Parsed Soniox realtime WebSocket frame. */
export interface ParsedSonioxMessage {
  chunks: SttChunk[]
  hasTokens: boolean
  endpoint: boolean
  finished: boolean
  error?: string
}

/** Parse a raw Soniox WebSocket JSON frame; `null` for non-object / malformed payloads. */
export function parseSonioxMessage(value: unknown): ParsedSonioxMessage | null {
  if (!isRecord(value)) return null
  const errCode = readField(value, 'error_code')
  const errMsg = readStringField(value, 'error_message')
  if (errCode !== undefined || errMsg !== undefined) {
    return {
      chunks: [],
      hasTokens: false,
      endpoint: false,
      finished: false,
      error: errMsg || (errCode !== undefined ? `Soniox 错误 (${String(errCode)})` : 'Soniox 处理失败'),
    }
  }
  const rawTokens = readField(value, 'tokens')
  const hasTokens = Array.isArray(rawTokens)
  const chunks: SttChunk[] = []
  let endpoint = false
  if (hasTokens) {
    for (const token of rawTokens) {
      const text = readStringField(token, 'text')
      if (text === undefined) continue
      if (text === '<end>') {
        endpoint = true
        continue
      }
      if (text === '<fin>') continue
      chunks.push({
        text,
        isFinal: readField(token, 'is_final') === true,
        kind: readStringField(token, 'translation_status') === 'translation' ? 'translation' : 'original',
      })
    }
  }
  return {
    chunks,
    hasTokens,
    endpoint,
    finished: readField(value, 'finished') === true,
  }
}

/** Collapse chunks into new-final + non-final text; keeps only translation or original so Soniox's interleaved streams don't bleed. */
export function reduceChunks(chunks: SttChunk[], translationEnabled: boolean): { newFinal: string; nonFinal: string } {
  let newFinal = ''
  let nonFinal = ''
  for (const chunk of chunks) {
    const isTranslation = chunk.kind === 'translation'
    if (translationEnabled !== isTranslation) continue
    if (chunk.isFinal) newFinal += chunk.text
    else nonFinal += chunk.text
  }
  return { newFinal, nonFinal }
}

/** Parse a Deepgram `Results` message; `null` for other/malformed messages. `speech_final` marks the utterance boundary (our endpoint). */
export function parseDeepgramResult(
  value: unknown
): { transcript: string; isFinal: boolean; speechFinal: boolean } | null {
  if (readStringField(value, 'type') !== 'Results') return null
  const alternatives = readField(readField(value, 'channel'), 'alternatives')
  if (!Array.isArray(alternatives) || alternatives.length === 0) return null
  const first: unknown = alternatives[0]
  const transcript = readStringField(first, 'transcript')
  if (transcript === undefined) return null
  return {
    transcript,
    isFinal: readField(value, 'is_final') === true,
    speechFinal: readField(value, 'speech_final') === true,
  }
}

/** Parse a Gladia `transcript` message; `null` for other/malformed messages. `data.is_final` is also the endpoint. */
export function parseGladiaResult(value: unknown): { transcript: string; isFinal: boolean } | null {
  if (readStringField(value, 'type') !== 'transcript') return null
  const data = readField(value, 'data')
  const transcript = readStringField(readField(data, 'utterance'), 'text')
  if (transcript === undefined) return null
  return { transcript, isFinal: readField(data, 'is_final') === true }
}

// Han, kana and CJK/fullwidth punctuation; Hangul is left out since Korean spaces separate words.
const CJK_CHAR = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fc\uff00-\uffef]`
const CJK_GAP = new RegExp(String.raw`(?<=${CJK_CHAR})\s+(?=${CJK_CHAR})`, 'gu')

/** Drop the spaces some models emit between Chinese/Japanese characters (`今 天 我 们`), and lead space-separated scripts (Latin, Hangul) with a space so consecutive utterances don't glue. */
export function tidySpacing(text: string): string {
  const tidy = text.replace(CJK_GAP, '')
  return /^[\p{Script=Latin}\p{Script=Hangul}\d]/u.test(tidy) ? ` ${tidy}` : tidy
}

/** The transcripts in a Gemini Live server message; texts pass through {@link tidySpacing}. */
export interface GeminiLiveMessage {
  /** `inputTranscription`: authoritative text of a finished utterance; '' if the server sent none. */
  final?: string
  /** `interimInputTranscription`: the whole running hypothesis for the utterance in progress, not a delta. */
  interim?: string
}

/** Parse a Gemini Live server message; unrelated or malformed messages parse to all-empty. */
export function parseGeminiLiveMessage(value: unknown): GeminiLiveMessage {
  const content = readField(value, 'serverContent')
  const input = readField(content, 'inputTranscription')
  const interim = readStringField(readField(content, 'interimInputTranscription'), 'text')
  return {
    final: isRecord(input) ? tidySpacing(readStringField(input, 'text') ?? '') : undefined,
    interim: interim === undefined ? undefined : tidySpacing(interim),
  }
}

/** Live Translate emits immutable text deltas rather than STT's whole-utterance hypotheses. */
export function parseGeminiTranslationMessage(value: unknown): {
  original?: string
  translation?: string
  complete: boolean
  error?: string
} {
  const content = readField(value, 'serverContent')
  return {
    original: readStringField(readField(content, 'inputTranscription'), 'text'),
    translation: readStringField(readField(content, 'outputTranscription'), 'text'),
    complete: readField(content, 'generationComplete') === true || readField(content, 'turnComplete') === true,
    error: readStringField(readField(value, 'error'), 'message'),
  }
}

/** Text of TinyASR's `words`: spaced unless `join`; the Japanese and Cantonese models end sentences with a stray `.` after 。？！. */
function tinyAsrText(words: unknown[]): string {
  const text = words
    .map(word => (readField(word, 'join') === true ? '' : ' ') + (readStringField(word, 'text') ?? ''))
    .join('')
  return tidySpacing(text.trim().replace(/([。？！])\.+/g, '$1'))
}

/** Parse a TinyASR event array; each `commit` is a finished sentence, so it is also an endpoint. */
export function parseTinyAsrEvents(json: string): { chunks: SttChunk[]; endpoint: boolean } {
  const events: unknown = JSON.parse(json)
  const finals: SttChunk[] = []
  // A partial replaces the one before it, and a commit clears it.
  let partial: SttChunk | undefined
  for (const event of Array.isArray(events) ? events : []) {
    const words = (key: string): unknown[] => {
      const list = readField(event, key)
      return Array.isArray(list) ? list : []
    }
    const type = readStringField(event, 'type')
    if (type === 'commit') {
      const text = tinyAsrText(words('words'))
      if (text) finals.push({ text, isFinal: true, kind: 'original' })
      partial = undefined
    } else if (type === 'partial') {
      partial = { text: tinyAsrText([...words('open'), ...words('tail')]), isFinal: false, kind: 'original' }
    }
  }
  return { chunks: partial ? [...finals, partial] : finals, endpoint: finals.length > 0 }
}

/** Picker options from what `pick` returns per entry (`undefined` skips it): first id wins, `name` only if it differs, sorted by id. */
function toModelOptions(
  list: unknown,
  pick: (entry: unknown) => { id?: string; name?: string } | undefined
): SttModelOption[] {
  if (!Array.isArray(list)) return []
  const models: SttModelOption[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    const picked = pick(entry)
    if (!picked?.id || seen.has(picked.id)) continue
    seen.add(picked.id)
    const model: SttModelOption = { id: picked.id }
    const name = picked.name?.trim()
    if (name && name !== picked.id) model.name = name
    models.push(model)
  }
  models.sort((a, b) => a.id.localeCompare(b.id))
  return models
}

/** Parse Gemini's Live transcription and translation models into sorted, de-duplicated picker options. */
export function parseGeminiModels(value: unknown): SttModelOption[] {
  return toModelOptions(readField(value, 'models'), entry => {
    const methods = readField(entry, 'supportedGenerationMethods')
    if (!Array.isArray(methods) || !methods.includes('bidiGenerateContent')) return undefined
    const id = readStringField(entry, 'name')
      ?.trim()
      .replace(/^models\//, '')
    // Conversational Live models answer the speaker rather than transcribing or interpreting.
    return id && (id.includes('transcribe') || translationCapabilities('gemini', id).mode === 'required')
      ? { id, name: readStringField(entry, 'displayName') }
      : undefined
  })
}

/** Parse Soniox's `GET /v1/models` response; keeps real-time models only (async ones fail at session start). */
export function parseSonioxModels(value: unknown): SttModelOption[] {
  return toModelOptions(readField(value, 'models'), entry =>
    readStringField(entry, 'transcription_mode') === 'real_time'
      ? { id: readStringField(entry, 'id')?.trim(), name: readStringField(entry, 'name') }
      : undefined
  )
}

/** Parse Deepgram's `GET /v1/models` response into picker options; keeps only `streaming: true`, ids from `canonical_name` (fallback `name`), sorted + de-duped. */
export function parseDeepgramModels(value: unknown): SttModelOption[] {
  return toModelOptions(readField(value, 'stt'), entry => {
    if (readField(entry, 'streaming') !== true) return undefined
    const name = readStringField(entry, 'name')
    return { id: (readStringField(entry, 'canonical_name') ?? name)?.trim(), name }
  })
}

/**
 * Whisper's stock hallucinations on near-silence (subtitle credits, sign-offs, Amara.org), anchored to the whole
 * segment so speech that merely mentions 字幕 or 观看 survives.
 */
const WHISPER_HALLUCINATIONS: RegExp[] = [
  /^字幕(由|製作|制作|志願者?|志愿者?)[^。！？]{0,24}(提供|製作|制作|社[區区群])$/,
  /^[^。！？]{0,12}Amara\.org[^。！？]{0,24}$/i,
  /^(請|请)不吝(點贊|点赞|賜教|赐教)[^。！？]{0,24}$/,
  /^(謝謝|谢谢|感謝|感谢)(大家)?(觀看|观看|收看)$/,
  /^thanks?\s+for\s+watching$/i,
  /^(明鏡|明镜)(與|与)?(點點|点点)?(欄目|栏目)$/,
]

/** Whether a transcript segment is entirely a known Whisper hallucination (or empty). */
export function isWhisperHallucination(text: string): boolean {
  const normalized = text.trim().replace(/[\s。．.!！?？、,，~～]+$/u, '')
  if (!normalized) return true
  return WHISPER_HALLUCINATIONS.some(pattern => pattern.test(normalized))
}
