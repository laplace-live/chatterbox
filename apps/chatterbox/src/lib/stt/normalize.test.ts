import { describe, expect, test } from 'bun:test'

import type { SttChunk } from './types'

import {
  isWhisperHallucination,
  parseDeepgramModels,
  parseDeepgramResult,
  parseGeminiLiveMessage,
  parseGeminiModels,
  parseGeminiTranslationMessage,
  parseGladiaResult,
  parseSonioxMessage,
  parseTinyAsrEvents,
  reduceChunks,
  tidySpacing,
} from './normalize'

// Pure mappers: the seam that lets one STT consumer handle all providers.
describe('parseSonioxMessage', () => {
  test('extracts tokens, defaults kind to original, detects <end> endpoint, strips <end>/<fin>, and reports finished', () => {
    expect(
      parseSonioxMessage({
        tokens: [
          { text: 'hello', is_final: true },
          { text: '你好', is_final: true, translation_status: 'original' },
          { text: 'bonjour', is_final: false, translation_status: 'translation' },
          { text: '<end>', is_final: true },
          { text: '<fin>', is_final: true },
        ],
        finished: true,
      })
    ).toEqual({
      chunks: [
        { text: 'hello', isFinal: true, kind: 'original' },
        { text: '你好', isFinal: true, kind: 'original' },
        { text: 'bonjour', isFinal: false, kind: 'translation' },
      ],
      hasTokens: true,
      endpoint: true,
      finished: true,
    })
  })

  test('tolerates a missing tokens array', () => {
    expect(parseSonioxMessage({})).toEqual({
      chunks: [],
      hasTokens: false,
      endpoint: false,
      finished: false,
    })
  })

  test('maps error_code and error_message frames', () => {
    expect(parseSonioxMessage({ error_code: 401, error_message: 'Invalid API key' })?.error).toBe('Invalid API key')
    expect(parseSonioxMessage({ error_code: 503 })?.error).toBe('Soniox 错误 (503)')
    expect(parseSonioxMessage(null)).toBeNull()
  })
})

describe('reduceChunks', () => {
  const chunks: SttChunk[] = [
    { text: 'a', isFinal: true, kind: 'original' },
    { text: 'b', isFinal: false, kind: 'original' },
    { text: 'X', isFinal: true, kind: 'translation' },
    { text: 'Y', isFinal: false, kind: 'translation' },
  ]

  test('keeps only original chunks when translation is off', () => {
    expect(reduceChunks(chunks, false)).toEqual({ newFinal: 'a', nonFinal: 'b' })
  })

  test('keeps only translation chunks when translation is on', () => {
    expect(reduceChunks(chunks, true)).toEqual({ newFinal: 'X', nonFinal: 'Y' })
  })

  test('concatenates multiple finals in order', () => {
    expect(
      reduceChunks(
        [
          { text: 'foo', isFinal: true, kind: 'original' },
          { text: 'bar', isFinal: true, kind: 'original' },
        ],
        false
      )
    ).toEqual({ newFinal: 'foobar', nonFinal: '' })
  })
})

describe('parseDeepgramResult', () => {
  const build = (transcript: string, isFinal: boolean, speechFinal: boolean) => ({
    type: 'Results',
    is_final: isFinal,
    speech_final: speechFinal,
    channel: { alternatives: [{ transcript, confidence: 0.9 }] },
  })

  test('reads an interim result', () => {
    expect(parseDeepgramResult(build('hello', false, false))).toEqual({
      transcript: 'hello',
      isFinal: false,
      speechFinal: false,
    })
  })

  test('reads a final + speech_final result', () => {
    expect(parseDeepgramResult(build('done', true, true))).toEqual({
      transcript: 'done',
      isFinal: true,
      speechFinal: true,
    })
  })

  test('ignores non-Results messages and malformed shapes', () => {
    expect(parseDeepgramResult({ type: 'Metadata' })).toBeNull()
    expect(parseDeepgramResult({ type: 'Results', channel: { alternatives: [] } })).toBeNull()
    expect(parseDeepgramResult({ type: 'Results', channel: { alternatives: [{ confidence: 1 }] } })).toBeNull()
    expect(parseDeepgramResult(null)).toBeNull()
  })
})

describe('parseDeepgramModels', () => {
  test('keeps only streaming models, ids from canonical_name, sorted', () => {
    const models = parseDeepgramModels({
      stt: [
        { canonical_name: 'nova-3', name: 'nova-3', streaming: true, batch: true },
        { canonical_name: 'whisper-cloud', name: 'Whisper Cloud', streaming: false, batch: true },
        { canonical_name: 'nova-2-general', name: 'Nova 2 General', streaming: true, batch: true },
      ],
    })
    expect(models).toEqual([{ id: 'nova-2-general', name: 'Nova 2 General' }, { id: 'nova-3' }])
  })

  test('returns [] for a missing/non-array stt list', () => {
    expect(parseDeepgramModels({})).toEqual([])
    expect(parseDeepgramModels({ stt: 'nope' })).toEqual([])
    expect(parseDeepgramModels(null)).toEqual([])
  })
})

describe('parseGladiaResult', () => {
  const build = (text: string, isFinal: boolean) => ({
    type: 'transcript',
    session_id: 's',
    data: { id: 'u1', is_final: isFinal, utterance: { text, start: 0.1, end: 1.2, language: 'en' } },
  })

  test('reads a partial transcript', () => {
    expect(parseGladiaResult(build('hello', false))).toEqual({ transcript: 'hello', isFinal: false })
  })

  test('reads a final transcript', () => {
    expect(parseGladiaResult(build('done', true))).toEqual({ transcript: 'done', isFinal: true })
  })

  test('ignores non-transcript messages and malformed shapes', () => {
    expect(parseGladiaResult({ type: 'speech_start' })).toBeNull()
    expect(parseGladiaResult({ type: 'transcript', data: { is_final: true, utterance: {} } })).toBeNull()
    expect(parseGladiaResult({ type: 'transcript', data: { is_final: true } })).toBeNull()
    expect(parseGladiaResult({ type: 'transcript' })).toBeNull()
    expect(parseGladiaResult(null)).toBeNull()
  })
})

describe('parseTinyAsrEvents', () => {
  const word = (text: string, join = false) => ({ text, start: 0, end: 0.1, ...(join ? { join } : {}) })

  test('spaces words unless they join the one before', () => {
    expect(
      parseTinyAsrEvents([
        {
          type: 'partial',
          open: [word('你'), word('们', true), word('觉', true), word('得', true)],
          tail: [word('OK')],
        },
      ])
    ).toEqual({ chunks: [{ text: '你们觉得 OK', isFinal: false, kind: 'original' }], endpoint: false })
    expect(parseTinyAsrEvents([{ type: 'commit', words: [word('Good'), word('evening.')] }]).chunks[0].text).toBe(
      ' Good evening.'
    )
  })

  test('a commit is a finished sentence and drops the partial before it', () => {
    expect(
      parseTinyAsrEvents([
        { type: 'partial', open: [word('晚上')], tail: [] },
        { type: 'eou', at: 3.1, p: 0.93 },
        { type: 'commit', words: [word('晚上好。')] },
        { type: 'partial', open: [], tail: [] },
      ])
    ).toEqual({
      chunks: [
        { text: '晚上好。', isFinal: true, kind: 'original' },
        { text: '', isFinal: false, kind: 'original' },
      ],
      endpoint: true,
    })
    expect(
      parseTinyAsrEvents([
        { type: 'partial', open: [word('晚上')], tail: [] },
        { type: 'commit', words: [word('晚上好。')] },
      ])
    ).toEqual({
      chunks: [{ text: '晚上好。', isFinal: true, kind: 'original' }],
      endpoint: true,
    })
  })

  // Verbatim output of the ja and yue models.
  test('drops the full stop the Japanese and Cantonese models add after their own', () => {
    expect(parseTinyAsrEvents([{ type: 'commit', words: [word('皆さんこんばんは。.')] }]).chunks[0].text).toBe(
      '皆さんこんばんは。'
    )
    expect(parseTinyAsrEvents([{ type: 'commit', words: [word('有咩問題可以問我？.')] }]).chunks[0].text).toBe(
      '有咩問題可以問我？'
    )
    expect(parseTinyAsrEvents([{ type: 'commit', words: [word('version'), word('3.5')] }]).chunks[0].text).toBe(
      ' version 3.5'
    )
  })

  test('ignores batches without text', () => {
    expect(parseTinyAsrEvents([])).toEqual({ chunks: [], endpoint: false })
    expect(parseTinyAsrEvents([{ type: 'eou', at: 1, p: 0.2 }])).toEqual({ chunks: [], endpoint: false })
    expect(parseTinyAsrEvents([{ type: 'commit', words: [] }])).toEqual({ chunks: [], endpoint: false })
  })
})

describe('tidySpacing', () => {
  // Spaced-out strings below are verbatim gemini-3.5-transcribe-live output.
  test('removes spaces between Chinese/Japanese characters and punctuation', () => {
    expect(tidySpacing('今 天 我 们 来 玩 一 个 新 游 戏 。')).toBe('今天我们来玩一个新游戏。')
    expect(tidySpacing('感谢老板 送的')).toBe('感谢老板送的')
    expect(tidySpacing('今日は 良い 天気 です')).toBe('今日は良い天気です')
  })

  test('keeps spaces next to Latin text and between Korean words', () => {
    expect(tidySpacing('我觉得 OK 的')).toBe('我觉得 OK 的')
    expect(tidySpacing('안녕하세요 여러분')).toBe(' 안녕하세요 여러분')
  })

  test('leads Latin and Hangul text with a space so consecutive finals stay apart', () => {
    expect(tidySpacing('Hello everyone, welcome to the stream.')).toBe(' Hello everyone, welcome to the stream.')
    expect(tidySpacing('3 个人')).toBe(' 3 个人')
    expect(tidySpacing('欢迎')).toBe('欢迎')
    expect(tidySpacing('')).toBe('')
    // Finals are appended as-is by the tab, so check the joined result.
    expect(['안녕하세요', '여러분'].map(tidySpacing).join('')).toBe(' 안녕하세요 여러분')
    expect(['Hello there.', 'How are you?'].map(tidySpacing).join('')).toBe(' Hello there. How are you?')
    expect(['大家好。', '今天玩游戏。'].map(tidySpacing).join('')).toBe('大家好。今天玩游戏。')
  })
})

describe('parseGeminiLiveMessage', () => {
  const none = { final: undefined, interim: undefined }

  test('reads interim and final transcriptions', () => {
    expect(parseGeminiLiveMessage({ serverContent: { interimInputTranscription: { text: '你好' } } })).toEqual({
      ...none,
      interim: '你好',
    })
    expect(parseGeminiLiveMessage({ serverContent: { inputTranscription: { text: '你好世界。' } } })).toEqual({
      ...none,
      final: '你好世界。',
    })
  })

  test('tidies both texts', () => {
    expect(
      parseGeminiLiveMessage({ serverContent: { inputTranscription: { text: '今 天 我 们 来 玩 。' } } }).final
    ).toBe('今天我们来玩。')
    expect(parseGeminiLiveMessage({ serverContent: { interimInputTranscription: { text: 'Hello' } } }).interim).toBe(
      ' Hello'
    )
  })

  test('a text-less final still marks the utterance as finished', () => {
    expect(parseGeminiLiveMessage({ serverContent: { inputTranscription: {} } }).final).toBe('')
  })

  test('ignores unrelated and malformed messages', () => {
    expect(parseGeminiLiveMessage({ usageMetadata: { totalTokenCount: 3 } })).toEqual(none)
    expect(
      parseGeminiLiveMessage({ serverContent: { inputTranscription: 'x', interimInputTranscription: 1 } })
    ).toEqual(none)
    expect(parseGeminiLiveMessage(null)).toEqual(none)
  })
})

describe('parseGeminiModels', () => {
  const model = (name: string, methods: string[], displayName?: string) => ({
    name: `models/${name}`,
    displayName,
    supportedGenerationMethods: methods,
  })

  test('keeps Live transcription and translation models while excluding conversational agents', () => {
    const models = parseGeminiModels({
      models: [
        model('gemini-3.8-live', ['bidiGenerateContent'], 'Gemini 3.8 Live'),
        model('gemini-3.5-transcribe-live', ['bidiGenerateContent'], 'Gemini 3.5 Transcribe Live'),
        model('gemini-3.5-transcribe', ['generateContent', 'countTokens'], 'Gemini 3.5 Transcribe'),
        model('gemini-3.5-live-translate-preview', ['bidiGenerateContent']),
        model('gemini-4-transcribe-live', ['bidiGenerateContent']),
        model('gemini-3.5-transcribe-live', ['bidiGenerateContent']),
      ],
    })
    expect(models).toEqual([
      { id: 'gemini-3.5-live-translate-preview' },
      { id: 'gemini-3.5-transcribe-live', name: 'Gemini 3.5 Transcribe Live' },
      { id: 'gemini-4-transcribe-live' },
    ])
  })

  test('returns [] for a missing/non-array models list or malformed entries', () => {
    expect(parseGeminiModels({})).toEqual([])
    expect(parseGeminiModels({ models: 'nope' })).toEqual([])
    expect(parseGeminiModels({ models: [{ name: 'models/x-transcribe' }, null] })).toEqual([])
    expect(parseGeminiModels(null)).toEqual([])
  })
})

describe('parseGeminiTranslationMessage', () => {
  test('keeps text deltas verbatim, including split words and whitespace', () => {
    expect(
      parseGeminiTranslationMessage({
        serverContent: { inputTranscription: { text: 'Hel' }, outputTranscription: { text: '世界 ' } },
      })
    ).toEqual({ original: 'Hel', translation: '世界 ', complete: false, error: undefined })
  })

  test('recognizes output completion independently of source transcription', () => {
    expect(parseGeminiTranslationMessage({ serverContent: { inputTranscription: { text: 'Done.' } } }).complete).toBe(
      false
    )
    expect(parseGeminiTranslationMessage({ serverContent: { generationComplete: true } }).complete).toBe(true)
    expect(parseGeminiTranslationMessage({ serverContent: { turnComplete: true } }).complete).toBe(true)
  })

  test('recognizes errors without trusting malformed frames', () => {
    expect(parseGeminiTranslationMessage({ error: { message: 'Quota exceeded' } }).error).toBe('Quota exceeded')
    expect(parseGeminiTranslationMessage(null).complete).toBe(false)
  })
})

describe('isWhisperHallucination', () => {
  test('matches stock silence hallucinations', () => {
    expect(isWhisperHallucination('字幕由Amara.org社区提供')).toBe(true)
    expect(isWhisperHallucination('由 Amara.org 社群提供的字幕')).toBe(true)
    expect(isWhisperHallucination('請不吝點贊 訂閱')).toBe(true)
    expect(isWhisperHallucination('谢谢观看。')).toBe(true)
    expect(isWhisperHallucination('Thanks for watching!')).toBe(true)
    expect(isWhisperHallucination('   ')).toBe(true)
  })

  test('keeps legitimate speech that merely mentions the trigger words', () => {
    expect(isWhisperHallucination('这个字幕组翻译得很好啊大家去看看')).toBe(false)
    expect(isWhisperHallucination('感谢大家今天来观看我的直播真的很开心')).toBe(false)
    expect(isWhisperHallucination('我们来看看这个翻译对不对')).toBe(false)
    expect(isWhisperHallucination('观看人数已经破万了')).toBe(false)
  })
})
