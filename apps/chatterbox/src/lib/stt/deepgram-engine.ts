/** Deepgram realtime STT. The key rides the `['token', key]` subprotocol, so no auth header and no CORS. */

import type { SttEngine, SttEngineEventHandler, SttSessionParams } from './types'

import { DEEPGRAM_DEFAULT_MODEL, DEEPGRAM_WS_URL, STT_STOP_TIMEOUT_MS } from '../const'
import { parseDeepgramResult } from './normalize'
import { PCM_SAMPLE_RATE } from './pcm-capture'
import { createSocketEngine } from './socket-engine'

// Silence ms before speech_final; default 10 ms fragments too aggressively.
const ENDPOINTING_MS = '300'

export function createDeepgramEngine(params: SttSessionParams, onEvent: SttEngineEventHandler): SttEngine {
  return createSocketEngine(
    {
      deviceId: params.audioDeviceId,
      connect: async () => {
        const url = new URL(DEEPGRAM_WS_URL)
        url.searchParams.set('model', params.model || DEEPGRAM_DEFAULT_MODEL)
        url.searchParams.set('encoding', 'linear16')
        url.searchParams.set('sample_rate', String(PCM_SAMPLE_RATE))
        url.searchParams.set('channels', '1')
        url.searchParams.set('interim_results', 'true')
        url.searchParams.set('smart_format', 'true')
        url.searchParams.set('endpointing', ENDPOINTING_MS)
        const language = params.languageHints[0]
        if (language) url.searchParams.set('language', language)
        return { url: url.toString(), protocols: ['token', params.apiKey] }
      },
      // Raw binary PCM16 frames — no base64, no JSON wrapper.
      encodeFrame: frame => frame,
      onMessage: message => {
        const result = parseDeepgramResult(message)
        if (!result) return
        if (result.transcript) {
          onEvent({
            type: 'transcript',
            chunks: [{ text: result.transcript, isFinal: result.isFinal, kind: 'original' }],
          })
        }
        if (result.speechFinal) onEvent({ type: 'endpoint' })
      },
      // Never opened ⇒ handshake/auth failure, which the browser surfaces only as a close.
      closeError: ({ opened, stopping }) =>
        opened || stopping ? undefined : new Error('连接失败，请检查 Deepgram API Key 或网络'),
      // Deepgram flushes buffered audio, sends the final results and Metadata, then closes the socket itself.
      drain: {
        message: () => ({ type: 'CloseStream' }),
        ms: STT_STOP_TIMEOUT_MS - 2000,
        error: '等待 Deepgram 最终结果超时',
      },
    },
    onEvent
  )
}
