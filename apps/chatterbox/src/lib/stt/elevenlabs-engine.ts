/**
 * ElevenLabs Scribe v2 Realtime over a raw WebSocket; `@elevenlabs/client` bundles `livekit-client`, whose
 * import-time webrtc-adapter shim throws in the bilibili page. Transcription only: `params.translation` is ignored.
 */

import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { ELEVENLABS_API_BASE, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_WS_URL } from '../const'
import { readStringField } from '../utils'
import { int16ToBase64 } from './audio'
import { PCM_SAMPLE_RATE } from './pcm-capture'
import { createSocketEngine, fetchJson } from './socket-engine'

// Fatal types end the session; transient warnings (commit_throttled, rate_limited, …) are ignored.
const FATAL_MESSAGE_TYPES = new Set([
  'error',
  'auth_error',
  'quota_exceeded',
  'unaccepted_terms',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'transcriber_error',
])

const COMMIT_WAIT_MS = 3000

export function createElevenLabsEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  // Audio sent since the last committed transcript, which VAD may not have committed yet.
  let uncommittedAudio = false

  return createSocketEngine(
    {
      deviceId: params.audioDeviceId,
      connect: async () => {
        const key = params.apiKey.trim()
        if (!key) throw new Error('请填写 ElevenLabs API Key')
        // A WebSocket can't carry the `xi-api-key` header, so mint a single-use token (~15 min) for `?token=`.
        const body = await fetchJson(
          `${ELEVENLABS_API_BASE}/single-use-token/realtime_scribe`,
          { method: 'POST', headers: { 'xi-api-key': key } },
          '令牌响应'
        )
        const token = readStringField(body, 'token')
        if (token === undefined) throw new Error('ElevenLabs 令牌响应格式不正确（缺少 token 字段）')

        const url = new URL(ELEVENLABS_WS_URL)
        url.searchParams.set('model_id', params.model || ELEVENLABS_DEFAULT_MODEL)
        url.searchParams.set('audio_format', 'pcm_16000')
        url.searchParams.set('commit_strategy', 'vad')
        const languageCode = params.languageHints[0]
        if (languageCode) url.searchParams.set('language_code', languageCode)
        url.searchParams.set('token', token)
        return { url: url.toString() }
      },
      encodeFrame: frame => {
        uncommittedAudio = true
        return JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: int16ToBase64(frame),
          sample_rate: PCM_SAMPLE_RATE,
        })
      },
      onMessage: (message, { finish, fail, draining }) => {
        const messageType = readStringField(message, 'message_type')
        if (messageType === 'partial_transcript' || messageType === 'committed_transcript') {
          const text = readStringField(message, 'text')
          const isFinal = messageType === 'committed_transcript'
          if (isFinal) uncommittedAudio = false
          if (text) {
            onEvent({ type: 'transcript', chunks: [{ text, isFinal, kind: 'original' }] })
            if (isFinal) onEvent({ type: 'endpoint' })
          }
          if (isFinal && draining) finish()
        } else if (messageType && FATAL_MESSAGE_TYPES.has(messageType)) {
          const detail = readStringField(message, 'error')
          fail(new Error(detail ? `${messageType}: ${detail}` : messageType))
        }
      },
      // Commit pending speech on stop; ElevenLabs answers with committed_transcript but leaves closing to us.
      drain: {
        message: () =>
          uncommittedAudio
            ? { message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: PCM_SAMPLE_RATE }
            : undefined,
        ms: COMMIT_WAIT_MS,
      },
    },
    onEvent
  )
}
