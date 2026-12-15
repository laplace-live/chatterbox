/**
 * Gladia live transcription and translation over one WebSocket. `POST /live` (key in the `x-gladia-key` header, plain
 * CORS `fetch`) returns a one-shot socket URL carrying a session token, so the key never rides the socket.
 */

import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { GLADIA_API_BASE, GLADIA_DEFAULT_MODEL, STT_STOP_TIMEOUT_MS } from '../const'
import { readField, readStringField } from '../utils'
import { int16ToBase64 } from './audio'
import { parseGladiaResult } from './normalize'
import { PCM_SAMPLE_RATE } from './pcm-capture'
import { createSocketEngine, fetchJson } from './socket-engine'

// 0.3 s trailing silence ends an utterance ≈ one danmaku; Gladia's 0.05 s default fragments too much.
const ENDPOINTING_SECONDS = 0.3

export function createGladiaEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  const translatedIds = new Set<string>()

  return createSocketEngine(
    {
      deviceId: params.audioDeviceId,
      startup: { ms: 15_000, error: 'Gladia 连接超时' },
      connect: async signal => {
        const key = params.apiKey.trim()
        if (!key) throw new Error('请填写 Gladia API Key')
        const languages = params.languageHints
        const body = await fetchJson(
          `${GLADIA_API_BASE}/live`,
          {
            method: 'POST',
            headers: { 'x-gladia-key': key, 'content-type': 'application/json' },
            signal,
            body: JSON.stringify({
              encoding: 'wav/pcm',
              sample_rate: PCM_SAMPLE_RATE,
              bit_depth: 16,
              channels: 1,
              model: params.model || GLADIA_DEFAULT_MODEL,
              endpointing: ENDPOINTING_SECONDS,
              // `[]` auto-detects; >1 hint (or none) allows mid-stream language switches.
              language_config: { languages, code_switching: languages.length !== 1 },
              ...(params.translation
                ? {
                    realtime_processing: {
                      translation: true,
                      translation_config: { target_languages: [params.translation.targetLanguage], model: 'base' },
                    },
                    messages_config: { receive_realtime_processing_events: true },
                  }
                : {}),
            }),
          },
          '会话响应'
        )
        const url = readStringField(body, 'url')
        if (url === undefined) throw new Error('Gladia 会话响应格式不正确（缺少 url 字段）')
        return { url }
      },
      encodeFrame: frame => JSON.stringify({ type: 'audio_chunk', data: { chunk: int16ToBase64(frame) } }),
      onMessage: (message, { finish, fail }) => {
        const type = readStringField(message, 'type')
        const error = readField(message, 'error')
        if (error != null || type === 'error') {
          fail(new Error(readStringField(error, 'message') ?? readStringField(message, 'message') ?? 'Gladia 处理失败'))
          return
        }
        if (type === 'end_session') {
          finish()
          return
        }
        if (type === 'translation') {
          if (!params.translation) return
          const data = readField(message, 'data')
          const translated = readField(data, 'translated_utterance')
          const text = readStringField(translated, 'text')
          const language = readStringField(translated, 'language') ?? readStringField(data, 'target_language')
          if (text === undefined || (language && language !== params.translation.targetLanguage)) return
          const id = readStringField(data, 'utterance_id')
          if (id && translatedIds.has(id)) return
          if (id) translatedIds.add(id)
          const segment = text && !/\s$/.test(text) ? `${text} ` : text
          onEvent({ type: 'transcript', chunks: [{ text: segment, isFinal: true, kind: 'translation' }] })
          onEvent({ type: 'endpoint' })
          return
        }
        const result = parseGladiaResult(message)
        if (!result) return
        onEvent({
          type: 'transcript',
          chunks: [{ text: result.transcript, isFinal: result.isFinal, kind: 'original' }],
        })
        if (result.isFinal && !params.translation) onEvent({ type: 'endpoint' })
      },
      closeError: ({ code, opened }) =>
        !opened
          ? new Error('连接失败，请检查 Gladia API Key 或网络')
          : code === 1000
            ? undefined
            : new Error('Gladia 连接意外关闭'),
      // Translation can arrive after end_recording; only end_session closes the stream.
      drain: {
        message: () => ({ type: 'stop_recording' }),
        ms: STT_STOP_TIMEOUT_MS - 2000,
        error: '等待 Gladia 最终结果超时',
      },
    },
    onEvent
  )
}
