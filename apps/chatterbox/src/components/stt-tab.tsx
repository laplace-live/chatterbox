import { type Signal, useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'

import type {
  SttChunk,
  SttEngine,
  SttEngineEvent,
  SttEngineFactory,
  SttModelOption,
  SttProvider,
  SttSessionParams,
} from '../lib/stt/types'

import { tryAiEvasion } from '../lib/ai-evasion'
import { ensureRoomId, getCsrfToken } from '../lib/api'
import {
  DEEPGRAM_DEFAULT_MODEL,
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_TRANSLATION_MODE,
  GEMINI_API_BASE,
  GEMINI_DEFAULT_MODEL,
  GEMINI_TRANSLATION_MODEL,
  GEMINI_TRANSLATION_STOP_TIMEOUT_MS,
  GLADIA_DEFAULT_MODEL,
  OPENAI_STT_DEFAULT_BASE_URL,
  OPENAI_STT_DEFAULT_MODEL,
  OPENAI_TRANSLATION_MODEL,
  SONIOX_DEFAULT_MODEL,
  STT_STOP_TIMEOUT_MS,
  WEB_AUDIO_DEVICE_ID,
  WHISPER_CPP_URL,
} from '../lib/const'
import { appendLog } from '../lib/log'
import { applyReplacements } from '../lib/replacement'
import { enqueueDanmaku, SendPriority } from '../lib/send-queue'
import {
  aiChatEnabled,
  deepgramApiKey,
  deepgramLanguage,
  deepgramModel,
  deepgramModels,
  elevenLabsApiKey,
  elevenLabsLanguageCode,
  elevenLabsMode,
  elevenLabsTranslationTarget,
  elevenLabsTranslationToken,
  elevenLabsTranslationVoiceId,
  geminiApiKey,
  geminiBaseUrl,
  geminiLanguage,
  geminiModel,
  geminiModels,
  geminiTranslationTarget,
  gladiaApiKey,
  gladiaLanguage,
  gladiaTranslationEnabled,
  gladiaTranslationTarget,
  openaiSttApi,
  openaiSttApiKey,
  openaiSttBaseUrl,
  openaiSttLanguage,
  openaiSttModel,
  openaiSttTranslationEnabled,
  openaiTranslationApiKey,
  openaiTranslationTarget,
  sonioxApiKey,
  sonioxLanguageHints,
  sonioxModel,
  sonioxModels,
  sonioxTranslationEnabled,
  sonioxTranslationTarget,
  sttAudioDeviceId,
  sttAutoSend,
  sttEndpointReached,
  sttMaxLength,
  sttProvider,
  sttRunning,
  sttTranscriptBuffer,
  sttUtteranceStartedAt,
  sttWrapBrackets,
  tinyAsrBaseUrl,
  tinyAsrLanguage,
} from '../lib/store'
import { translationCapabilities } from '../lib/stt/capabilities'
import { createDeepgramEngine } from '../lib/stt/deepgram-engine'
import { createElevenLabsEngine } from '../lib/stt/elevenlabs-engine'
import { createElevenLabsTranslationEngine } from '../lib/stt/elevenlabs-translation-engine'
import { createGeminiEngine } from '../lib/stt/gemini-engine'
import { createGladiaEngine } from '../lib/stt/gladia-engine'
import { fetchDeepgramModels, fetchGeminiModels, fetchSonioxModels } from '../lib/stt/model-list'
import { reduceChunks } from '../lib/stt/normalize'
import { createOpenAiCompatEngine } from '../lib/stt/openai-compat-engine'
import { createOpenAiTranslationEngine } from '../lib/stt/openai-translation-engine'
import { createSonioxEngine } from '../lib/stt/soniox-engine'
import { createTinyAsrEngine } from '../lib/stt/tinyasr-engine'
import { TINYASR_DEFAULT_BASE_URL, TINYASR_LANGUAGES, tinyAsrLanguageOf } from '../lib/stt/tinyasr-models'
import { errorMessage, isHttpUrl, splitTextSmart, stripTrailingPunctuation } from '../lib/utils'
import { wrapSegment, wrapSplitLen } from '../lib/wrap'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Combobox } from './ui/combobox'
import { Input, type InputProps } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect } from './ui/native-select'
import { ScrollArea } from './ui/scroll-area'
import { Separator } from './ui/separator'

const STT_FLUSH_DELAY_MS = 5000

const HEADING_CLASS = 'font-bold mb-2'
const ROW_CLASS = 'flex gap-2 items-center flex-wrap mb-2'
const FIELDSET_CLASS = 'm-0 min-w-0 border-0 p-0'

const IDLE_STATUS = '未启动'
const MODEL_FETCH_COLORS = { loading: '#666', done: '#36a185', failed: '#f44' }

const TARGET_LABELS: Record<string, string> = { en: 'English', zh: '中文', ja: '日本語', ko: '한국어' }

type LanguageOption = { value: string; label: string }

const AUTO_DETECT: LanguageOption = { value: '', label: '自动检测' }
/** Picker option labeled with `code`'s `TARGET_LABELS` name; `value` defaults to the code. */
const lang = (code: string, value = code): LanguageOption => ({ value, label: TARGET_LABELS[code] })

// Single-value language pickers; Soniox uses multi-hint checkboxes instead.
// '' = auto-detect, except Deepgram ('multi'); Gemini needs full BCP-47 tags.
const AUTO_DETECT_LANGUAGES = [AUTO_DETECT, lang('zh'), lang('en'), lang('ja'), lang('ko')]
const DEEPGRAM_LANGUAGES = [{ value: 'multi', label: '多语种' }, lang('en'), lang('zh'), lang('ja'), lang('ko')]
const GEMINI_LANGUAGES = [
  AUTO_DETECT,
  lang('zh', 'cmn-Hans-CN'),
  lang('en', 'en-US'),
  lang('ja', 'ja-JP'),
  lang('ko', 'ko-KR'),
]

interface ProviderSettings {
  label: string
  signupUrl: string
  /** Absent when the provider needs none. */
  apiKey?: Signal<string>
  /** Model id the session uses. */
  model: () => string
  /** Custom API root input. */
  baseUrl?: { id: string; label: string; signal: Signal<string>; placeholder: string }
  language?: { signal: Signal<string>; options: readonly LanguageOption[] }
  /** Model-list endpoint; the others have a fixed or free-text model. */
  picker?: {
    model: Signal<string>
    models: Signal<SttModelOption[]>
    fetch: (apiKey: string) => Promise<SttModelOption[]>
  }
  translation?: { enabled?: Signal<boolean>; target?: Signal<string> }
  /** Builds one session's engine from params snapshotted at start. */
  engine: SttEngineFactory
}

// Key order is the provider dropdown order.
const PROVIDERS: Record<SttProvider, ProviderSettings> = {
  soniox: {
    label: 'Soniox',
    signupUrl: 'https://soniox.com/',
    apiKey: sonioxApiKey,
    model: () => sonioxModel.value || SONIOX_DEFAULT_MODEL,
    picker: { model: sonioxModel, models: sonioxModels, fetch: fetchSonioxModels },
    translation: { enabled: sonioxTranslationEnabled, target: sonioxTranslationTarget },
    engine: createSonioxEngine,
  },
  elevenlabs: {
    label: 'ElevenLabs',
    signupUrl: 'https://elevenlabs.io/',
    apiKey: elevenLabsApiKey,
    model: () => elevenLabsMode.value,
    language: { signal: elevenLabsLanguageCode, options: AUTO_DETECT_LANGUAGES },
    translation: { target: elevenLabsTranslationTarget },
    engine: (params, onEvent) =>
      params.model === ELEVENLABS_TRANSLATION_MODE
        ? createElevenLabsTranslationEngine(params, onEvent)
        : createElevenLabsEngine(params, onEvent),
  },
  deepgram: {
    label: 'Deepgram',
    signupUrl: 'https://deepgram.com/',
    apiKey: deepgramApiKey,
    model: () => deepgramModel.value || DEEPGRAM_DEFAULT_MODEL,
    language: { signal: deepgramLanguage, options: DEEPGRAM_LANGUAGES },
    picker: { model: deepgramModel, models: deepgramModels, fetch: fetchDeepgramModels },
    engine: createDeepgramEngine,
  },
  gladia: {
    label: 'Gladia',
    signupUrl: 'https://gladia.io/',
    apiKey: gladiaApiKey,
    model: () => GLADIA_DEFAULT_MODEL,
    language: { signal: gladiaLanguage, options: AUTO_DETECT_LANGUAGES },
    translation: { enabled: gladiaTranslationEnabled, target: gladiaTranslationTarget },
    engine: createGladiaEngine,
  },
  gemini: {
    label: 'Google AI Studio',
    signupUrl: 'https://aistudio.google.com/apikey',
    apiKey: geminiApiKey,
    model: () => geminiModel.value.trim() || GEMINI_DEFAULT_MODEL,
    baseUrl: { id: 'geminiBaseUrl', label: '接口地址', signal: geminiBaseUrl, placeholder: GEMINI_API_BASE },
    language: { signal: geminiLanguage, options: GEMINI_LANGUAGES },
    picker: { model: geminiModel, models: geminiModels, fetch: key => fetchGeminiModels(key, geminiBaseUrl.value) },
    translation: { target: geminiTranslationTarget },
    engine: createGeminiEngine,
  },
  openai: {
    label: 'OpenAI 实时翻译',
    signupUrl: 'https://platform.openai.com/api-keys',
    apiKey: openaiTranslationApiKey,
    model: () => OPENAI_TRANSLATION_MODEL,
    translation: { target: openaiTranslationTarget },
    engine: createOpenAiTranslationEngine,
  },
  'openai-compat': {
    label: '本地 / OpenAI 兼容',
    signupUrl: WHISPER_CPP_URL,
    apiKey: openaiSttApiKey,
    model: () => openaiSttModel.value.trim() || OPENAI_STT_DEFAULT_MODEL,
    baseUrl: {
      id: 'openaiSttBaseUrl',
      label: '服务地址',
      signal: openaiSttBaseUrl,
      placeholder: OPENAI_STT_DEFAULT_BASE_URL,
    },
    language: { signal: openaiSttLanguage, options: AUTO_DETECT_LANGUAGES },
    translation: { enabled: openaiSttTranslationEnabled },
    engine: createOpenAiCompatEngine,
  },
  tinyasr: {
    label: 'TinyASR（本机识别）',
    signupUrl: 'https://huggingface.co/TelegramMessenger/TinyASR',
    model: () => tinyAsrLanguageOf(tinyAsrLanguage.value).pack,
    baseUrl: {
      id: 'tinyAsrBaseUrl',
      label: '下载源',
      signal: tinyAsrBaseUrl,
      placeholder: TINYASR_DEFAULT_BASE_URL,
    },
    language: { signal: tinyAsrLanguage, options: TINYASR_LANGUAGES },
    engine: createTinyAsrEngine,
  },
}

const isSttProvider = (value: string): value is SttProvider => value in PROVIDERS

type TextRowProps = Omit<InputProps, 'id' | 'value' | 'onInput'> & { id: string; label: string; signal: Signal<string> }

/** Labeled text input bound to a string signal. */
function TextRow({ id, label, signal, ...props }: TextRowProps) {
  return (
    <div class={ROW_CLASS}>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        {...props}
        value={signal.value}
        onInput={e => {
          signal.value = e.currentTarget.value
        }}
      />
    </div>
  )
}

/** Final text followed by the dimmed provisional tail. */
function TranscriptBox({ title, final, pending }: { title: string; final: string; pending: string }) {
  return (
    <div class='my-2'>
      <div class='mb-1 font-bold'>{title}</div>
      <ScrollArea className='max-h-25 min-h-10 rounded bg-bg2 p-2 break-all'>
        <span>{final}</span>
        <span class='text-ga6'>{pending}</span>
      </ScrollArea>
    </div>
  )
}

export function SttTab() {
  const apiKeyVisible = useSignal(false)
  const state = useSignal<'stopped' | 'starting' | 'running' | 'stopping'>('stopped')
  const statusText = useSignal(IDLE_STATUS)
  const finalText = useSignal('')
  const nonFinalText = useSignal('')
  const sourceFinalText = useSignal('')
  const sourceNonFinalText = useSignal('')
  const audioDevices = useSignal<MediaDeviceInfo[]>([])
  const modelFetch = useSignal<{ kind: keyof typeof MODEL_FETCH_COLORS; text: string } | null>(null)

  // One accumulator suffices: translation mode is fixed per session, so reduceChunks picks the right stream.
  const acc = useRef('')
  const sendBuffer = useRef('')
  const flushTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const isFlushing = useRef(false)
  // Translation toggle captured at start() so long-lived handlers see the value picked at click time.
  const translationModeRef = useRef(false)
  const sessionTarget = useRef('en')
  const sessionHasSource = useRef(true)
  const stopWatchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const engine = useRef<SttEngine | null>(null)

  const sessionLabel = () => (translationModeRef.current ? '同传' : '转录')

  const enumerateMics = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      audioDevices.value = devices.filter(d => d.kind === 'audioinput')
    } catch (err) {
      appendLog(`🔴 枚举麦克风失败：${errorMessage(err)}`)
    }
  }

  // Browsers hide device labels until mic permission is granted; getUserMedia forces the prompt, then re-enumerate.
  const requestMicPermission = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      appendLog('🔴 当前浏览器不支持麦克风访问')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      for (const track of stream.getTracks()) track.stop()
      await enumerateMics()
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        appendLog('❌ 麦克风权限被拒绝，请在浏览器地址栏左侧的权限设置中允许使用麦克风')
      } else if (name === 'NotFoundError') {
        appendLog('❌ 未找到麦克风设备')
      } else {
        appendLog(`🔴 麦克风权限请求失败：${errorMessage(err)}`)
      }
    }
  }

  useEffect(() => {
    void enumerateMics()
    const onChange = () => void enumerateMics()
    navigator.mediaDevices?.addEventListener?.('devicechange', onChange)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', onChange)
  }, [])

  useEffect(() => () => engine.current?.cancel(), [])

  const clearTranscripts = () => {
    acc.current = ''
    finalText.value = ''
    nonFinalText.value = ''
    sourceFinalText.value = ''
    sourceNonFinalText.value = ''
  }

  const resetState = () => {
    state.value = 'stopped'
    sttRunning.value = false
    statusText.value = IDLE_STATUS
    sendBuffer.current = ''
    isFlushing.current = false
    clearTranscripts()
    clearTimeout(stopWatchdog.current)
    clearTimeout(flushTimeout.current)
  }

  const sendSegment = async (segment: string) => {
    if (!segment.trim()) return
    const label = sessionLabel()
    try {
      const roomId = await ensureRoomId()
      const csrfToken = getCsrfToken()
      if (!csrfToken) {
        appendLog(`❌ ${label}：未找到登录信息`)
        return
      }
      const result = await enqueueDanmaku(segment, roomId, csrfToken, SendPriority.STT, 'stt')
      appendLog(result, label, segment)
      if (!result.success && !result.cancelled) {
        await tryAiEvasion(segment, roomId, csrfToken, label, 'stt')
      }
    } catch (err) {
      appendLog(`🔴 ${label}发送出错：${errorMessage(err)}`)
    }
  }

  const flushBuffer = async () => {
    if (isFlushing.current) return
    isFlushing.current = true
    try {
      clearTimeout(flushTimeout.current)
      if (!sendBuffer.current.trim()) return
      const wrap = sttWrapBrackets.value
      // Reserve the 【】 wrapper graphemes so the wrapped segment still fits the max length.
      const splitLen = wrapSplitLen(sttMaxLength.value || 40, wrap)
      const processedText = applyReplacements(sendBuffer.current.trim())
      sendBuffer.current = ''
      for (const segment of splitTextSmart(processedText, splitLen)) {
        const clean = stripTrailingPunctuation(segment)
        if (!clean) continue
        await sendSegment(wrapSegment(clean, wrap))
      }
    } finally {
      isFlushing.current = false
    }
  }

  // Provider-agnostic: finals feed the sliding display, send buffer, and AI-Chat buffer; non-finals only refresh the provisional display.
  const handleTranscript = (chunks: SttChunk[]) => {
    const { newFinal, nonFinal } = reduceChunks(chunks, translationModeRef.current)
    if (newFinal && sttAutoSend.value) {
      sendBuffer.current += newFinal
      clearTimeout(flushTimeout.current)
      if (state.value === 'running') flushTimeout.current = setTimeout(() => void flushBuffer(), STT_FLUSH_DELAY_MS)
    }
    // One char past the 500 shown keeps the `…` marker without holding the whole session.
    acc.current = (acc.current + newFinal).slice(-501)
    finalText.value = acc.current.length > 500 ? `…${acc.current.slice(-500)}` : acc.current
    if (!translationModeRef.current || chunks.some(chunk => chunk.kind === 'translation')) {
      nonFinalText.value = nonFinal
    }
    const withSource = translationModeRef.current && sessionHasSource.current
    const original = withSource ? reduceChunks(chunks, false) : { newFinal, nonFinal }
    if (withSource && chunks.some(chunk => chunk.kind === 'original')) {
      sourceFinalText.value = (sourceFinalText.peek() + original.newFinal).slice(-500)
      sourceNonFinalText.value = original.nonFinal
    }
    // Non-final text counts too: AI 融入 frames the whole utterance, which starts before its first final.
    if (sttUtteranceStartedAt.peek() === null && (original.newFinal + original.nonFinal).trim()) {
      sttUtteranceStartedAt.value = Date.now()
    }
    // Only AI 融入 reads this buffer, and it clears it on start, so skip it while off instead of growing it.
    if (original.newFinal && aiChatEnabled.peek()) sttTranscriptBuffer.value += original.newFinal
  }

  const handleEndpoint = () => {
    if (sttAutoSend.value) {
      // Translation lags the original by a few hundred ms; delay the flush so the utterance tail isn't clipped.
      setTimeout(() => void flushBuffer(), translationModeRef.current ? 300 : 0)
    }
    // Fire unconditionally (independent of auto-send) so AI Chat still triggers when danmaku auto-send is off.
    sttEndpointReached.value = true
  }

  const handleFinished = async () => {
    // Disarm up front: a terminal event arrived, so a slow flush below must not trip the stop watchdog.
    clearTimeout(stopWatchdog.current)
    // Wait for an in-flight flush to settle, capped at 10s (100 × 100 ms) to avoid hanging on a stuck call.
    for (let i = 0; i < 100 && isFlushing.current; i++) await new Promise(r => setTimeout(r, 100))
    await flushBuffer()
    appendLog(`🎤 ${sessionLabel()}已停止`)
    resetState()
  }

  const handleError = (err: Error) => {
    console.error('STT error:', err)
    const message = err.message || String(err)
    const label = PROVIDERS[sttProvider.value].label
    // Errors are terminal on every engine (no 'finished' follows); unwind first since resetState clears status.
    clearTimeout(stopWatchdog.current)
    if (state.value !== 'stopped') resetState()
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      appendLog('❌ 麦克风权限被拒绝，请在浏览器设置中允许使用麦克风')
      statusText.value = '麦克风权限被拒绝'
    } else if (err.name === 'NotFoundError') {
      appendLog('❌ 未找到麦克风设备')
      statusText.value = '未找到麦克风'
    } else {
      appendLog(`🔴 ${label} 错误：${message}`)
      statusText.value = `错误: ${message}`
    }
  }

  const handleConnected = () => {
    state.value = 'running'
    sttRunning.value = true
    if (translationModeRef.current) {
      const target = sessionTarget.current
      statusText.value = `正在转录并翻译为${TARGET_LABELS[target] ?? target}…`
      appendLog(`🎤 同传已启动（目标语言：${target}）`)
    } else {
      statusText.value = '正在转录…'
      appendLog('🎤 转录已启动')
    }
  }

  const handleEngineEvent = (event: SttEngineEvent) => {
    if (event.type === 'transcript') handleTranscript(event.chunks)
    else if (event.type === 'endpoint') handleEndpoint()
    else if (event.type === 'status') statusText.value = event.text
    else if (event.type === 'connected') handleConnected()
    else if (event.type === 'finished') void handleFinished()
    else handleError(event.error)
  }

  const provider = sttProvider.value
  const meta = PROVIDERS[provider]
  const isSoniox = provider === 'soniox'
  // Batch provider: no realtime socket, no interim transcripts, key optional.
  const isOpenAiCompat = provider === 'openai-compat'
  const isGemini = provider === 'gemini'
  const isTinyAsr = provider === 'tinyasr'
  const isElevenTranslation = provider === 'elevenlabs' && elevenLabsMode.value === ELEVENLABS_TRANSLATION_MODE
  const apiKeySignal = isElevenTranslation ? elevenLabsTranslationToken : meta.apiKey
  const modelPicker = meta.picker
  const activeApiKey = apiKeySignal?.value.trim() ?? ''
  const activeBaseUrl = meta.baseUrl?.signal.value.trim() ?? ''

  // Fall back to default if the saved device is gone; the persisted reset is deferred to toggle() to avoid a store write during render.
  const devices = audioDevices.value
  const savedDeviceId = sttAudioDeviceId.value
  const isWebAudio = savedDeviceId === WEB_AUDIO_DEVICE_ID
  const savedDeviceMissing = !!savedDeviceId && !isWebAudio && !devices.some(d => d.deviceId === savedDeviceId)

  const model = meta.model()
  const capabilities = translationCapabilities(provider, model, openaiSttApi.value)
  const translationSettings = meta.translation
  const requestedTarget = translationSettings?.target?.value ?? 'en'
  const targetLanguage = capabilities.targets.includes(requestedTarget) ? requestedTarget : 'en'
  const translationEnabled =
    capabilities.mode === 'required' || (capabilities.mode === 'optional' && !!translationSettings?.enabled?.value)
  const languageSettings = meta.language

  const params: SttSessionParams = {
    apiKey: isElevenTranslation ? '' : activeApiKey,
    audioDeviceId: savedDeviceMissing ? '' : savedDeviceId,
    model,
    languageHints: isSoniox
      ? sonioxLanguageHints.value
      : languageSettings?.signal.value
        ? [languageSettings.signal.value]
        : [],
    ...(meta.baseUrl ? { baseUrl: activeBaseUrl } : {}),
    ...(isOpenAiCompat ? { translationApi: openaiSttApi.value } : {}),
    ...(translationEnabled
      ? {
          translation: {
            targetLanguage: isGemini && targetLanguage === 'zh' ? 'zh-Hans' : targetLanguage,
            ...(provider === 'elevenlabs'
              ? {
                  voiceId: elevenLabsTranslationVoiceId.value.trim(),
                  authorizationToken: elevenLabsTranslationToken.value.trim(),
                }
              : {}),
          },
        }
      : {}),
  }

  const refreshModels = async () => {
    if (!modelPicker || !apiKeySignal || modelFetch.value?.kind === 'loading') return
    const key = apiKeySignal.value
    const baseUrl = geminiBaseUrl.value
    // A custom Gemini host's @connect prompt can hold the request while the key or address is edited; drop that outcome.
    const stale = () => isGemini && (apiKeySignal.value !== key || geminiBaseUrl.value !== baseUrl)
    modelFetch.value = { kind: 'loading', text: '正在获取模型列表…' }
    try {
      const models = await modelPicker.fetch(key)
      if (stale()) {
        modelFetch.value = null
        return
      }
      modelPicker.models.value = models
      modelFetch.value = { kind: 'done', text: `已获取 ${models.length} 个实时模型` }
    } catch (err) {
      if (stale()) {
        modelFetch.value = null
        return
      }
      const msg = errorMessage(err)
      modelFetch.value = { kind: 'failed', text: `获取失败：${msg}` }
      appendLog(`❌ ${meta.label} 模型列表获取失败：${msg}`)
    }
  }

  const toggle = () => {
    if (state.value === 'stopped') {
      // Local servers and TinyASR need no key, so they gate on a valid address instead; TinyASR's may be blank.
      const addressOnly = isOpenAiCompat || isTinyAsr
      const ready = addressOnly ? isHttpUrl(activeBaseUrl) || (isTinyAsr && !activeBaseUrl) : !!activeApiKey
      if (!ready) {
        const missing = addressOnly
          ? `${meta.baseUrl?.label}（http:// 或 https://）`
          : isElevenTranslation
            ? 'Authorization Token'
            : 'API Key'
        appendLog(`⚠️ 请先输入 ${meta.label} ${missing}`)
        statusText.value = `请输入${missing}`
        return
      }
      if (provider === 'elevenlabs' && translationEnabled && !elevenLabsTranslationVoiceId.value.trim()) {
        statusText.value = '请输入 ElevenLabs Voice ID'
        return
      }
      // Persist the device fallback here, deferred from render to avoid a signal write during render.
      if (savedDeviceMissing) {
        appendLog('⚠️ 已选麦克风不可用，已切换至系统默认')
        sttAudioDeviceId.value = ''
      }
      clearTranscripts()
      state.value = 'starting'
      statusText.value = '正在连接…'
      translationModeRef.current = translationEnabled
      sessionTarget.current = targetLanguage
      sessionHasSource.current = !isOpenAiCompat
      // An earlier session's interim-only utterance never finalized; don't let it stretch the next frame window.
      if (!sttTranscriptBuffer.peek()) sttUtteranceStartedAt.value = null
      // The engine acquires audio and its socket itself, reporting failure as an `error` event.
      engine.current?.cancel()
      const session = meta.engine(params, handleEngineEvent)
      engine.current = session
      session.start()
    } else if (state.value === 'starting') {
      engine.current?.cancel()
      resetState()
    } else if (state.value === 'running') {
      state.value = 'stopping'
      statusText.value = '正在停止…'
      // 'stopping' has no cancel affordance, so force-end a shutdown that never reports back; finished/error disarm it.
      clearTimeout(stopWatchdog.current)
      stopWatchdog.current = setTimeout(
        () => {
          if (state.value !== 'stopping') return
          appendLog(`⚠️ ${sessionLabel()}停止超时，已强制结束会话`)
          engine.current?.cancel()
          resetState()
        },
        isGemini && translationModeRef.current ? GEMINI_TRANSLATION_STOP_TIMEOUT_MS : STT_STOP_TIMEOUT_MS
      )
      void engine.current?.stop()
    }
  }

  const updateLangHints = (lang: string, checked: boolean) => {
    let hints = [...sonioxLanguageHints.value]
    if (checked && !hints.includes(lang)) hints.push(lang)
    else if (!checked) hints = hints.filter(h => h !== lang)
    if (hints.length === 0) hints = ['zh']
    sonioxLanguageHints.value = hints
  }

  const locked = state.value !== 'stopped'
  const showingTranslation = locked ? translationModeRef.current : translationEnabled

  const modeLabel = showingTranslation ? '同传' : '转录'

  const btnText = {
    stopped: `开始${modeLabel}`,
    starting: `取消${modeLabel}`,
    running: `停止${modeLabel}`,
    stopping: '停止中…',
  }[state.value]

  const modelFetching = modelFetch.value?.kind === 'loading'
  // Any text but the idle one while stopped reports a problem.
  const statusColor = {
    stopped: statusText.value === IDLE_STATUS ? '#666' : '#f44',
    starting: '#666',
    running: '#36a185',
    stopping: '#36a185',
  }[state.value]
  const hints = sonioxLanguageHints.value
  // Labels are blank until mic permission is granted, so a non-empty label means "already granted".
  const hasMicLabels = devices.some(d => d.label)

  const knownModels = isGemini
    ? [{ id: GEMINI_DEFAULT_MODEL }, { id: GEMINI_TRANSLATION_MODEL }, ...(modelPicker?.models.value ?? [])]
    : (modelPicker?.models.value ?? [])
  const modelOptions = [...new Map(knownModels.map(m => [m.id, m])).values()].map(m => ({
    value: m.id,
    label: m.id,
    searchText: [m.id, m.name].filter(Boolean).join(' '),
  }))

  return (
    <>
      <fieldset disabled={locked} class={FIELDSET_CLASS}>
        <div class='my-2'>
          <div class={HEADING_CLASS}>语音服务</div>
          <div class={ROW_CLASS}>
            <Label htmlFor='sttProvider'>服务商</Label>
            <NativeSelect
              id='sttProvider'
              className='min-w-37.5 flex-1 pr-5'
              value={provider}
              // Locked while live: a provider switch would only take effect on the next start.
              disabled={locked}
              onChange={e => {
                const next = e.currentTarget.value
                if (isSttProvider(next)) sttProvider.value = next
              }}
            >
              {Object.entries(PROVIDERS).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div class='text-ga6'>
            {capabilities.mode === 'required'
              ? '当前模型用于同传，将语音翻译为目标语言。'
              : capabilities.mode === 'optional'
                ? '当前模型支持转录，也可开启同传输出译文。'
                : '当前模型仅转录原文。'}
          </div>
          {isOpenAiCompat && <div class='text-ga6'>分段转录，延迟约 1–4 秒，无实时预览</div>}
        </div>
      </fieldset>

      <Separator />

      <div class='my-2'>
        <div class={HEADING_CLASS}>{isTinyAsr ? 'TinyASR 设置' : `${meta.label} API 设置`}</div>
        {meta.baseUrl && <TextRow {...meta.baseUrl} disabled={locked} className='min-w-37.5 flex-1' />}
        {apiKeySignal && (
          <div class={ROW_CLASS}>
            <Input
              type={apiKeyVisible.value ? 'text' : 'password'}
              disabled={locked}
              placeholder={
                isOpenAiCompat
                  ? 'API Key（本地服务可留空）'
                  : isElevenTranslation
                    ? 'ElevenLabs Authorization Token'
                    : `输入 ${meta.label} API Key`
              }
              className='min-w-37.5 flex-1'
              value={apiKeySignal.value}
              onInput={e => {
                apiKeySignal.value = e.currentTarget.value
              }}
            />
            <Button
              variant='outline'
              size='sm'
              onClick={() => {
                apiKeyVisible.value = !apiKeyVisible.value
              }}
            >
              {apiKeyVisible.value ? '隐藏' : '显示'}
            </Button>
          </div>
        )}
        <div class='my-2 text-ga6'>
          {isOpenAiCompat ? (
            <>
              指向任意 OpenAI 兼容的语音识别服务。本地部署可参考{' '}
              <a href={meta.signupUrl} target='_blank' class='text-link' rel='noopener'>
                whisper.cpp
              </a>
              ，无需 API Key；填写云端地址（如 Groq、OpenAI）时才需要。whisper-server 需以{' '}
              <code>--request-path /v1 --inference-path /audio/transcriptions</code> 参数启动以匹配默认地址。 使用
              whisper.cpp 时，请将「接口类型」设为「whisper.cpp（多语言模型）」后再启用翻译。
            </>
          ) : isTinyAsr ? (
            <>
              使用{' '}
              <a href={meta.signupUrl} target='_blank' class='text-link' rel='noopener'>
                TinyASR
              </a>{' '}
              模型在浏览器内识别，音频不会上传，也无需 API Key。每种语言首次使用时需下载约 40
              MB，之后从浏览器缓存加载。无法直连 Hugging Face 时，可在「下载源」填写镜像地址（如{' '}
              <code>https://hf-mirror.com</code>）。
            </>
          ) : isElevenTranslation ? (
            <>填写企业 Realtime Translation 的 Authorization Token；Scribe API Key 不适用于此处。</>
          ) : (
            <>
              前往{' '}
              <a href={meta.signupUrl} target='_blank' class='text-link' rel='noopener'>
                {meta.label}
              </a>{' '}
              {isGemini ? (
                <>
                  获取 API Key。接口地址留空即直连 Google；无法直连时可填反向代理地址（如转发至{' '}
                  <code>generativelanguage.googleapis.com</code> 的 Cloudflare Worker）
                </>
              ) : (
                '注册账号并获取 API Key'
              )}
            </>
          )}
        </div>
      </div>

      <Separator />

      <fieldset disabled={locked} class={FIELDSET_CLASS}>
        <div class='my-2'>
          <div class={HEADING_CLASS}>语音识别设置</div>
          <div class={ROW_CLASS}>
            <Label htmlFor='sttAudioDevice'>设备</Label>
            <NativeSelect
              id='sttAudioDevice'
              className='min-w-37.5 flex-1 pr-5'
              value={savedDeviceId}
              onChange={e => {
                sttAudioDeviceId.value = e.currentTarget.value
              }}
            >
              <option value=''>系统默认</option>
              <option value={WEB_AUDIO_DEVICE_ID}>获取网页声音</option>
              {devices.map((d, i) => (
                <option key={d.deviceId || `mic-${i}`} value={d.deviceId}>
                  {d.label || `麦克风 ${i + 1}`}
                </option>
              ))}
              {savedDeviceMissing && <option value={savedDeviceId}>(已保存设备不可用)</option>}
            </NativeSelect>
            {!hasMicLabels && !isWebAudio && (
              <Button variant='outline' size='sm' onClick={() => void requestMicPermission()}>
                授权
              </Button>
            )}
            <Button variant='outline' size='sm' onClick={() => void enumerateMics()}>
              刷新
            </Button>
          </div>

          {modelPicker ? (
            <>
              {/* Free text keeps custom model IDs available alongside the listed choices. */}
              {isGemini && (
                <TextRow
                  id='geminiModel'
                  label='模型'
                  signal={geminiModel}
                  className='min-w-37.5 flex-1'
                  placeholder={GEMINI_DEFAULT_MODEL}
                />
              )}
              <div class={ROW_CLASS}>
                {!isGemini && <Label htmlFor='sttModel'>模型</Label>}
                <Combobox
                  id='sttModel'
                  className='min-w-37.5 flex-1'
                  value={modelPicker.model.value}
                  options={modelOptions}
                  onChange={v => {
                    modelPicker.model.value = v
                  }}
                  placeholder={isGemini ? '从模型列表选择' : '选择模型'}
                  searchPlaceholder='输入关键词过滤模型…'
                  emptyText='未找到匹配模型'
                  unloadedText={isGemini ? '可直接填写模型 ID，或点击「刷新」获取列表' : '请点击「刷新」获取模型列表'}
                  // Only once a list is loaded; before that `unloadedText` explains the empty picker.
                  missingLabel={modelOptions.length > 0 ? v => `${v}（已保存，不在当前列表中）` : undefined}
                />
                <Button
                  variant='outline'
                  size='sm'
                  disabled={modelFetching || !activeApiKey}
                  onClick={() => void refreshModels()}
                >
                  {modelFetching ? '加载中…' : '刷新'}
                </Button>
              </div>
              {modelFetch.value && (
                <div class='mb-2' style={{ color: MODEL_FETCH_COLORS[modelFetch.value.kind] }}>
                  {modelFetch.value.text}
                </div>
              )}
            </>
          ) : isOpenAiCompat ? (
            // Free text: servers disagree on whether /models exists or lists STT models at all.
            <TextRow
              id='openaiSttModel'
              label='模型'
              signal={openaiSttModel}
              className='min-w-37.5 flex-1'
              placeholder={OPENAI_STT_DEFAULT_MODEL}
            />
          ) : provider === 'elevenlabs' ? (
            <div class={ROW_CLASS}>
              <Label htmlFor='elevenLabsMode'>服务模式</Label>
              <NativeSelect
                id='elevenLabsMode'
                value={elevenLabsMode.value}
                onChange={e => {
                  elevenLabsMode.value = e.currentTarget.value
                }}
              >
                <option value={ELEVENLABS_DEFAULT_MODEL}>Scribe v2 Realtime · 转录</option>
                <option value={ELEVENLABS_TRANSLATION_MODE}>Realtime Translation · 同传（企业 Alpha）</option>
              </NativeSelect>
            </div>
          ) : (
            <div class={ROW_CLASS}>
              <Label>模型</Label>
              <span class='text-ga6'>{model}</span>
            </div>
          )}

          {isOpenAiCompat && (
            <div class={ROW_CLASS}>
              <Label htmlFor='openaiSttApi'>接口类型</Label>
              <NativeSelect
                id='openaiSttApi'
                value={openaiSttApi.value}
                onChange={e => {
                  openaiSttApi.value = e.currentTarget.value === 'whisper-cpp' ? 'whisper-cpp' : 'openai'
                }}
              >
                <option value='openai'>OpenAI 兼容</option>
                <option value='whisper-cpp'>whisper.cpp（多语言模型）</option>
              </NativeSelect>
            </div>
          )}

          {isSoniox ? (
            <div class={ROW_CLASS}>
              <span>语言提示：</span>
              {['zh', 'en', 'ja', 'ko'].map(lang => (
                <Checkbox
                  key={lang}
                  id={`stt-lang-${lang}`}
                  checked={hints.includes(lang)}
                  onChange={e => updateLangHints(lang, e.currentTarget.checked)}
                  label={TARGET_LABELS[lang]}
                />
              ))}
            </div>
          ) : languageSettings && (capabilities.mode !== 'required' || isElevenTranslation) ? (
            <div class={ROW_CLASS}>
              <Label htmlFor='sttLanguage'>{isElevenTranslation ? '源语言' : '转录语言'}</Label>
              <NativeSelect
                id='sttLanguage'
                className='min-w-25 pr-5'
                value={languageSettings.signal.value}
                onChange={e => {
                  languageSettings.signal.value = e.currentTarget.value
                }}
              >
                {languageSettings.options.map(l => (
                  <option key={l.value || 'auto'} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
        </div>
      </fieldset>
      <div class='my-2'>
        <div class={ROW_CLASS}>
          <Label htmlFor='sttMaxLength'>超过</Label>
          <Input
            id='sttMaxLength'
            type='number'
            min='1'
            className='w-20'
            value={sttMaxLength.value}
            onInput={e => {
              const v = parseInt(e.currentTarget.value, 10) || 1
              sttMaxLength.value = Math.max(1, v)
            }}
          />
          <span>字自动分段</span>
        </div>
        <div class='flex flex-wrap items-center gap-2'>
          <Checkbox id='sttAutoSend' bind={sttAutoSend} label='自动将输出文本发送为弹幕' />
          <Checkbox id='sttWrapBrackets' bind={sttWrapBrackets} label='使用【】包裹输出文本' />
        </div>
      </div>

      <fieldset disabled={locked} class={FIELDSET_CLASS}>
        {capabilities.mode !== 'none' && (
          <>
            <Separator />
            <div class='my-2'>
              <div class={HEADING_CLASS}>同传设置</div>
              {capabilities.mode === 'optional' && translationSettings?.enabled && (
                <div class={ROW_CLASS}>
                  <Checkbox
                    id='sttTranslationEnabled'
                    bind={translationSettings.enabled}
                    label={isOpenAiCompat ? '启用分段翻译' : '启用同传'}
                  />
                </div>
              )}
              <div class={ROW_CLASS}>
                <Label htmlFor='sttTranslationTarget'>翻译目标语言</Label>
                <NativeSelect
                  id='sttTranslationTarget'
                  value={targetLanguage}
                  disabled={capabilities.targets.length === 1}
                  onChange={e => {
                    if (translationSettings?.target) translationSettings.target.value = e.currentTarget.value
                  }}
                >
                  {capabilities.targets.map(lang => (
                    <option key={lang} value={lang}>
                      {TARGET_LABELS[lang] ?? lang}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              {provider === 'elevenlabs' && (
                <>
                  <TextRow id='elevenLabsTranslationVoiceId' label='Voice ID' signal={elevenLabsTranslationVoiceId} />
                  <div class='text-ga6'>需要已开通 Realtime Translation 的企业账号；服务要求提供 Voice ID。</div>
                </>
              )}
              <div class='text-ga6'>
                {isOpenAiCompat
                  ? 'Whisper 分段翻译仅输出英文；兼容服务须支持所选翻译接口。'
                  : '同传时显示原文与译文，自动发送使用译文。'}
              </div>
            </div>
          </>
        )}

        <Separator />
      </fieldset>
      <div class='my-2'>
        <div class={ROW_CLASS}>
          <Button
            variant={state.value === 'running' || state.value === 'starting' ? 'destructive' : 'default'}
            size='sm'
            disabled={state.value === 'stopping'}
            onClick={() => void toggle()}
          >
            {btnText}
          </Button>
          <span style={{ color: statusColor }}>{statusText.value}</span>
        </div>
        {showingTranslation && !isOpenAiCompat && (
          <TranscriptBox title='原文转录：' final={sourceFinalText.value} pending={sourceNonFinalText.value} />
        )}
        <TranscriptBox
          title={showingTranslation ? '翻译结果：' : '转录结果：'}
          final={finalText.value}
          pending={nonFinalText.value}
        />
      </div>
    </>
  )
}
