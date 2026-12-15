import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { OPENAI_TRANSLATION_MODEL } from '../const'
import { gmFetch } from '../gm-fetch'
import { readField, readStringField } from '../utils'
import { int16ToBase64 } from './audio'
import { createTranslationSocket } from './translation-socket'
import { createTranslationText } from './translation-text'

const TRANSLATIONS_ENDPOINT = 'api.openai.com/v1/realtime/translations'

/** OpenAI continuous translation, authenticated with a short-lived browser credential. */
export function createOpenAiTranslationEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  const translationText = createTranslationText(onEvent)
  const engine = createTranslationSocket(
    {
      deviceId: params.audioDeviceId,
      sampleRate: 24000,
      connect: async signal => {
        const key = params.apiKey.trim()
        const language = params.translation?.targetLanguage.trim()
        if (!key) throw new Error('请填写 OpenAI API Key')
        if (!language) throw new Error('请选择同传目标语言')
        const model = params.model.trim() || OPENAI_TRANSLATION_MODEL
        const response = await gmFetch(`https://${TRANSLATIONS_ENDPOINT}/client_secrets`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session: {
              model,
              audio: {
                input: { transcription: { model: 'gpt-realtime-whisper' } },
                output: { language },
              },
            },
          }),
          signal,
          timeout: 15000,
        })
        if (!response.ok) throw new Error(`OpenAI 同传认证失败（HTTP ${response.status}）`)
        const body: unknown = await response.json()
        const token = readStringField(body, 'value')
        if (!token) throw new Error('OpenAI 同传凭据响应缺少 value')
        const url = new URL(`wss://${TRANSLATIONS_ENDPOINT}`)
        url.searchParams.set('model', model)
        return { url: url.toString(), protocols: ['realtime', `openai-insecure-api-key.${token}`] }
      },
      audio: frame => ({ type: 'session.input_audio_buffer.append', audio: int16ToBase64(frame) }),
      stopMessage: { type: 'session.close' },
      onMessage: (message, controls) => {
        const type = readStringField(message, 'type')
        if (type === 'session.created') controls.ready()
        if (type === 'session.closed') controls.finish()
        if (type === 'session.output_transcript.delta' || type === 'session.input_transcript.delta') {
          const text = readStringField(message, 'delta')
          if (!text) return
          if (type === 'session.output_transcript.delta') {
            translationText.push(text)
          } else {
            onEvent({ type: 'transcript', chunks: [{ text, isFinal: true, kind: 'original' }] })
          }
        }
        if (type === 'error') {
          controls.fail(
            new Error(`OpenAI 同传失败：${readStringField(readField(message, 'error'), 'message') ?? '未知错误'}`)
          )
        }
      },
    },
    event => {
      if (event.type === 'finished') translationText.flush()
      else if (event.type === 'error') translationText.cancel()
      onEvent(event)
    }
  )
  return {
    ...engine,
    cancel: () => {
      translationText.cancel()
      engine.cancel()
    },
  }
}
