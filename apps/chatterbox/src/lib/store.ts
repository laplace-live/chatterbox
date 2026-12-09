import { computed, effect, signal } from '@preact/signals'

import type { BilibiliEmoticonPackage, FavoriteEmote } from '../types'
import type { FloatingRect } from './floating-input-rect'
import type { LlmModel } from './llm'
import type { SonioxModel } from './soniox-models'
import type { SttModelOption, SttProvider, SttTranslationApi } from './stt/types'

import { GM_deleteValue, GM_getValue, GM_setValue } from '$'
import {
  DEEPGRAM_DEFAULT_MODEL,
  DEFAULT_INVISIBLE_CHAR,
  ELEVENLABS_DEFAULT_MODEL,
  GEMINI_DEFAULT_MODEL,
  OPENAI_STT_DEFAULT_BASE_URL,
  OPENAI_STT_DEFAULT_MODEL,
  SONIOX_DEFAULT_MODEL,
} from './const'
import {
  cachedRoomId,
  danmakuMaxChars,
  danmakuMaxUnits,
  resolveAutoSendMaxUnits,
  roomDanmakuChars,
  roomDanmakuUnits,
} from './danmaku-limit'
import { gmSignal, migrateGmKey } from './gm-signal'
import { appendLog } from './log'
import { DEFAULT_AI_CHAT_PROMPTS, DEFAULT_GLOBAL_PROMPT, DEFAULT_KANCHI_PROMPT, READ_THE_ROOM_PROMPT } from './prompts'
import { resolveInvisibleChar } from './utils'

export { cachedRoomId, danmakuMaxChars, danmakuMaxUnits, roomDanmakuChars, roomDanmakuUnits }

// GM-persisted settings
export const msgSendInterval = gmSignal('msgSendInterval', 1)
/** Optional 独轮车 split-length override in full-width Chinese characters ("字"); `null` = follow the room's detected cap. */
export const autoSendMaxLength = gmSignal<number | null>('autoSendMaxLength', null)
/** Effective 独轮车 split budget in Bilibili half-width units: `autoSendMaxLength * 2` (clamped to `roomDanmakuUnits` when known), else `danmakuMaxUnits`. */
export const effectiveAutoSendMaxUnits = computed(() =>
  resolveAutoSendMaxUnits(autoSendMaxLength.value, roomDanmakuUnits.value)
)
export const randomColor = gmSignal('randomColor', false)
export const randomInterval = gmSignal('randomInterval', false)
export const randomChar = gmSignal('randomChar', false)
export const aiEvasion = gmSignal('aiEvasion', false)
// Char both of the above insert: a preset char, or `INVISIBLE_CHAR_CUSTOM` to use `invisibleCharCustom` (raw input, parsed on read).
export const invisibleCharPreset = gmSignal<string>('invisibleCharPreset', DEFAULT_INVISIBLE_CHAR)
export const invisibleCharCustom = gmSignal('invisibleCharCustom', '')
/** Resolved char for `randomChar` / `aiEvasion`; always non-empty. */
export const invisibleChar = computed(() => resolveInvisibleChar(invisibleCharPreset.value, invisibleCharCustom.value))
// Wrap each 常规发送 segment in full-width 【】. Split budget reserves 4 half-width units (see `wrapSplitUnits`) so a wrapped segment still fits `danmakuMaxUnits`.
export const normalSendWrapBrackets = gmSignal('normalSendWrapBrackets', false)
// 路怒模式 for 常规发送: when re-sending the exact same text within the 5s `ROAD_RAGE_WINDOW_MS` window, inject `invisibleChar` at a fresh position (see `road-rage.ts`) so B站's duplicate filter doesn't drop the repeat.
export const normalSendRoadRage = gmSignal('normalSendRoadRage', false)
// YOLO mode for 常规发送: Enter auto-polishes text via the LLM before sending.
export const normalSendYolo = gmSignal('normalSendYolo', false)
// YOLO mode for 独轮车 (auto-send): polish upfront per round (one LLM call per non-emote template line) before the send loop, keeping the per-send `msgSendInterval` cadence untouched.
export const autoSendYolo = gmSignal('autoSendYolo', false)
export const forceScrollDanmaku = gmSignal('forceScrollDanmaku', false)
/** Box this account's danmaku on the video like B站's own sends; see `lib/self-danmaku-border.ts`. */
export const selfDanmakuBorder = gmSignal('selfDanmakuBorder', false)
export const optimizeLayout = gmSignal('optimizeLayout', false)
export const hideUidWatermark = gmSignal('hideUidWatermark', false)
// One-shot default flip: v4.13.0 persisted `floatingInputEnabled: false` for everyone, so enable existing users once while letting later opt-outs stick.
;(() => {
  if (GM_getValue<boolean>('floatingInputDefaultMigrated', false) === true) return
  GM_setValue('floatingInputEnabled', true)
  GM_setValue('floatingInputDefaultMigrated', true)
})()
export const floatingInputEnabled = gmSignal('floatingInputEnabled', true)
/** Whether the floating danmaku input box is minimized to the status bar toggle. */
export const floatingInputMinimized = gmSignal('floatingInputMinimized', true)
/** Floating input box rect, remembered across reloads; `null` until first moved or resized. */
export const floatingInputRect = gmSignal<FloatingRect | null>('floatingInputRect', null)
export const danmakuDirectMode = gmSignal('danmakuDirectMode', true)
export const danmakuDirectConfirm = gmSignal('danmakuDirectConfirm', false)
export const danmakuDirectAlwaysShow = gmSignal('danmakuDirectAlwaysShow', false)
/** 允许 LAPLACE Chat 控制台发送弹幕; synced so the dashboard bridge and every room tab agree. */
export const laplaceChatRelayEnabled = gmSignal('laplaceChatRelayEnabled', false, { syncTabs: true })
// Audio-only mode: `livePlayer.stopPlayback()` halts the native HLS pull, then a true audio-only FLV stream (`only_audio=1` from the app endpoint — web endpoint ignores it) plays via hidden `<audio>` + mpegts.js. ~180 vs ~1700 kbps. See `lib/audio-only.ts`.
/** 'off' = 视频, 'on' = 仅音频, 'auto' = 自适应音频 (audio-only just while the tab is hidden). */
export type AudioOnlyMode = 'off' | 'on' | 'auto'
migrateGmKey('audioOnlyEnabled', 'audioOnlyMode', (v): AudioOnlyMode => (v === true ? 'on' : 'off'))
export const audioOnlyMode = gmSignal<AudioOnlyMode>('audioOnlyMode', 'off')
// Whether audio-only is engaged right now. Runtime, derived from `audioOnlyMode` (+ tab visibility for 'auto') by `lib/audio-only.ts`.
export const audioOnlyActive = signal(false)
// Audio-only playback controls. Not GM-persisted: re-seeded from the native player's volume/mute each engage, and user changes are saved into B站's own player settings instead (`persistAudioOnlyVolume`). `audioOnlyVolume` is 0–1.
export const audioOnlyVolume = signal(1)
export const audioOnlyMuted = signal(false)
// Auto-seek (自动追帧): nudges `playbackRate` to minimize latency; targets the hidden `<audio>` while `audioOnlyActive`. Event-driven (no polling). Threshold in seconds = target buffered-ahead. See `lib/auto-seek.ts`.
export const autoSeekEnabled = gmSignal('autoSeekEnabled', false)
export const autoSeekBufferThreshold = gmSignal('autoSeekBufferThreshold', 1.7)
// Keep seeking while the tab is hidden (events throttle to ~1Hz there, still enough to drive the ladder).
export const autoSeekWhenHidden = gmSignal('autoSeekWhenHidden', false)
// Rest at 0.99x instead of 1x on live: Chrome clicks on every switch between 1x and another rate. See `IDLE_SLOW_RATE`.
export const autoSeekAvoidPops = gmSignal('autoSeekAvoidPops', true)
// Auto-quality (自动原画): one-shot switch to 原画 (qn=10000) on page load, so later manual picks stay respected. Inert when `audioOnlyActive` (avoids ping-pong with its stopPlayback watchdog). See `lib/auto-quality.ts`.
export const autoQualityEnabled = gmSignal('autoQualityEnabled', false)

// Status bar info items (魔法期 / 公会 / MCN from Laplace workers), each independently gated; the local 用户备注 item always shows. See `InfoItems`.
export const infoFertilityEnabled = gmSignal('infoFertilityEnabled', false)
export const infoGuildEnabled = gmSignal('infoGuildEnabled', false)
export const infoMcnEnabled = gmSignal('infoMcnEnabled', false)
/** Whether the status bar's 主播信息 items are folded away. */
export const statusBarInfoCollapsed = gmSignal('statusBarInfoCollapsed', false)

export const activeTab = gmSignal('activeTab', 'fasong')
export const msgTemplates = gmSignal<string[]>('MsgTemplates', [])
export const activeTemplateIndex = gmSignal('activeTemplateIndex', 0)
export const logPanelOpen = gmSignal('logPanelOpen', false)
export const autoSendPanelOpen = gmSignal('autoSendPanelOpen', true)
export const autoBlendPanelOpen = gmSignal('autoBlendPanelOpen', true)
export const aiChatPanelOpen = gmSignal('aiChatPanelOpen', true)
export const normalSendPanelOpen = gmSignal('normalSendPanelOpen', true)
export const memesPanelOpen = gmSignal('memesPanelOpen', true)
// Master switch for the 烂梗库's networking: when off, no requests at all (no list fetch, no 30s polling, no copy-count reports).
export const memesEnabled = gmSignal('memesEnabled', false)
/** 礼物 tab: leave read events out of the list. The key predates gifts in the tab. */
export const giftTabHideRead = gmSignal('superChatHideRead', false)
/** 礼物 tab: event kinds the viewer filtered out; hidden rather than shown, so a kind added later starts visible. */
export const giftTabHiddenKinds = gmSignal<string[]>('giftTabHiddenKinds', [])
/** 礼物 tab: LAPLACE Chat's 倒序, flipping the list's order (oldest or cheapest first). */
export const giftTabSortReverse = gmSignal('giftTabSortReverse', false)
/** 礼物 tab: LAPLACE Chat's 按价格排序, highest price first instead of newest first. */
export const giftTabSortByPrice = gmSignal('giftTabSortByPrice', false)
/** 礼物 tab: LAPLACE Chat's 隐藏金额 ≤ ¥n 的礼物, in CNY, for the 礼物 kind only; 0 hides none. */
export const giftTabGiftFilterByPrice = gmSignal('giftTabGiftFilterByPrice', 0)
/** 礼物 tab: mark a 醒目留言 read once its relay has posted all of it. */
export const giftTabAutoMarkRead = gmSignal('giftTabAutoMarkRead', true)
export const dialogOpen = gmSignal('dialogOpen', false)

// Per-section open state for the Settings tab accordions; default closed.
export const settingsRulesOpen = gmSignal('settingsRulesOpen', false)
export const settingsBlacklistOpen = gmSignal('settingsBlacklistOpen', false)
export const settingsLlmOpen = gmSignal('settingsLlmOpen', false)
export const settingsAutoSeekOpen = gmSignal('settingsAutoSeekOpen', false)
export const settingsFeaturesOpen = gmSignal('settingsFeaturesOpen', false)
export const settingsUserNotesOpen = gmSignal('settingsUserNotesOpen', false)
export const settingsLogOpen = gmSignal('settingsLogOpen', false)
export const settingsImportExportOpen = gmSignal('settingsImportExportOpen', false)
export const settingsDebugOpen = gmSignal('settingsDebugOpen', false)
// Floating panel width in CSS px. Resize handle clamps writes to [DIALOG_MIN_WIDTH, viewport-aware max] so a corrupted GM value can't render an off-screen dialog.
export const dialogWidth = gmSignal('dialogWidth', 300)

// Auto-blend (自动融入): when x distinct users send the same danmaku z+ times within y seconds, auto-send it once, then freeze the detector for b seconds.
export const autoBlendUniqueUsers = gmSignal('autoBlendUniqueUsers', 3) // x
export const autoBlendWindowSec = gmSignal('autoBlendWindowSec', 15) // y
export const autoBlendMinOccurrences = gmSignal('autoBlendMinOccurrences', 3) // z
export const autoBlendCooldownSec = gmSignal('autoBlendCooldownSec', 10) // b
// When true, b is derived from chat velocity (CPM), clamped 2–60 s, and the fixed `autoBlendCooldownSec` is ignored.
export const autoBlendCooldownAuto = gmSignal('autoBlendCooldownAuto', false)
export const autoBlendUseReplacements = gmSignal('autoBlendUseReplacements', true)
// When true, drop incoming danmaku matching recently triggered texts (auto-sent, randomly dropped, or decision-skipped) so a repeating chat can't re-trigger after cooldown. Tracked per startAutoBlend session (cleared on stop).
export const autoBlendAvoidRepeat = gmSignal('autoBlendAvoidRepeat', false)
// How many recent triggers to dedupe against when `autoBlendAvoidRepeat` is on.
export const autoBlendAvoidRepeatCount = gmSignal('autoBlendAvoidRepeatCount', 3)
// Randomly skip a share of triggered trends so the bot doesn't fire on every single one. 100 = observe-only.
export const autoBlendRandomDrop = gmSignal('autoBlendRandomDrop', false)
export const autoBlendRandomDropPercent = gmSignal('autoBlendRandomDropPercent', 29)
// YOLO mode for 自动融入: LLM-polish each triggered trend before sending. Once per trigger (not per repeat) to preserve N-repeat semantics and bound LLM cost.
export const autoBlendYolo = gmSignal('autoBlendYolo', false)
// Per-room opt-in to remember 自动融入 on/off state across reloads.
export const persistAutoBlendState = gmSignal<Record<string, boolean>>('persistAutoBlendState', {})
// Cross-room blacklist: danmaku from these uids never count toward auto-blend triggers. uid → uname so the username shows in logs even after leaving the room.
export const autoBlendUserBlacklist = gmSignal<Record<string, string>>('autoBlendUserBlacklist', {})
// Cross-room message blacklist: drop danmaku whose trimmed text matches. Keyed by the same trimmed text `auto-blend` counts by; value always `1` (Record not Set for cheap JSON GM round-tripping).
export const autoBlendMessageBlacklist = gmSignal<Record<string, 1>>('autoBlendMessageBlacklist', {})

// LLM providers: multiple stored profiles, exactly one active. `apiBase` is the OpenAI-compatible root (`${apiBase}/models`, `/chat/completions`); `models` caches the fetched list per profile so switching providers keeps dropdowns populated without re-fetching.
export interface LlmProviderProfile {
  id: string
  name: string
  apiBase: string
  apiKey: string
  model: string
  models: LlmModel[]
}

export const LLM_DEFAULT_API_BASE = 'https://api.openai.com/v1'

// Migrate legacy single-provider keys → one profile. Value-based (gmSignal persists defaults, so key existence means nothing) and re-runnable: importing a pre-upgrade backup restores the legacy keys and clears `llmProviders`.
;(() => {
  const existing = GM_getValue<LlmProviderProfile[]>('llmProviders', [])
  if (existing.length > 0) return
  const base = GM_getValue('llmApiBase', '').trim()
  const apiKey = GM_getValue('llmApiKey', '').trim()
  const model = GM_getValue('llmModel', '').trim()
  const configured = !!apiKey || !!model || (!!base && base !== LLM_DEFAULT_API_BASE)
  if (configured) {
    let name = '默认'
    try {
      name = new URL(base).host || name
    } catch {}
    const profile: LlmProviderProfile = {
      id: crypto.randomUUID(),
      name,
      apiBase: base || LLM_DEFAULT_API_BASE,
      apiKey,
      model,
      models: GM_getValue<LlmModel[]>('llmModels', []),
    }
    GM_setValue('llmProviders', [profile])
    GM_setValue('llmActiveProviderId', profile.id)
  }
  for (const key of ['llmApiBase', 'llmApiKey', 'llmModel', 'llmModels']) GM_deleteValue(key)
})()

export const llmProviders = gmSignal<LlmProviderProfile[]>('llmProviders', [])
export const llmActiveProviderId = gmSignal('llmActiveProviderId', '')

/** Active provider profile; falls back to the first when the stored id is stale (e.g. hand-edited import), null when none exist. */
export const activeLlmProvider = computed<LlmProviderProfile | null>(() => {
  const list = llmProviders.value
  return list.find(p => p.id === llmActiveProviderId.value) ?? list[0] ?? null
})

/** Append a blank provider profile and make it active. */
export function addLlmProvider(): LlmProviderProfile {
  const profile: LlmProviderProfile = {
    id: crypto.randomUUID(),
    name: `服务商 ${llmProviders.value.length + 1}`,
    apiBase: LLM_DEFAULT_API_BASE,
    apiKey: '',
    model: '',
    models: [],
  }
  llmProviders.value = [...llmProviders.value, profile]
  llmActiveProviderId.value = profile.id
  return profile
}

/** Remove a provider profile; if it was active, the first remaining becomes active. */
export function removeLlmProvider(id: string): void {
  const rest = llmProviders.value.filter(p => p.id !== id)
  llmProviders.value = rest
  if (llmActiveProviderId.value === id || rest.length === 0) {
    llmActiveProviderId.value = rest[0]?.id ?? ''
  }
}

/** Patch one provider profile immutably (in-place mutation wouldn't persist through gmSignal). */
export function updateLlmProvider(id: string, patch: Partial<Omit<LlmProviderProfile, 'id'>>): void {
  llmProviders.value = llmProviders.value.map(p => (p.id === id ? { ...p, ...patch } : p))
}

export const llmPromptsGlobal = gmSignal<string[]>('llmPromptsGlobal', [DEFAULT_GLOBAL_PROMPT])
export const llmActivePromptGlobal = gmSignal('llmActivePromptGlobal', 0)
export const llmPromptsNormalSend = gmSignal<string[]>('llmPromptsNormalSend', [])
export const llmActivePromptNormalSend = gmSignal('llmActivePromptNormalSend', 0)
export const llmPromptsAutoBlend = gmSignal<string[]>('llmPromptsAutoBlend', [])
export const llmActivePromptAutoBlend = gmSignal('llmActivePromptAutoBlend', 0)
export const llmPromptsAutoSend = gmSignal<string[]>('llmPromptsAutoSend', [])
export const llmActivePromptAutoSend = gmSignal('llmActivePromptAutoSend', 0)

// One-shot: append 读空气融入 to lists saved before it shipped; the flag lets a later deletion stick.
;(() => {
  if (GM_getValue<boolean>('aiChatReadTheRoomSeeded', false) === true) return
  const stored = GM_getValue<unknown>('llmPromptsAiChat', undefined)
  // An emptied list stays empty: index 0 would silently make the new persona active.
  if (Array.isArray(stored) && stored.length > 0) GM_setValue('llmPromptsAiChat', [...stored, READ_THE_ROOM_PROMPT])
  GM_setValue('aiChatReadTheRoomSeeded', true)
})()
export const llmPromptsAiChat = gmSignal<string[]>('llmPromptsAiChat', [...DEFAULT_AI_CHAT_PROMPTS])
export const llmActivePromptAiChat = gmSignal('llmActivePromptAiChat', 0)
// 感知忍術: Copy Ninja mirrors rewrite master actions with these instead of copying verbatim.
export const llmPromptsKanchi = gmSignal<string[]>('llmPromptsKanchi', [DEFAULT_KANCHI_PROMPT])
export const llmActivePromptKanchi = gmSignal('llmActivePromptKanchi', 0)

// AI Chat ("AI 融入") settings; defaults mirror laplace-cap's `useAiChatter`.
// - `aiChatAutoSend`: Review mode by default; on = bypass candidate list, enqueue straight away.
// - `aiChatMaxMessageLength`: also fed into the JSON schema as `message.maxLength`.
// - `aiChatViewerInterval`: viewer-only generation every N viewer messages.
export const aiChatEnabled = gmSignal('aiChatEnabled', false)
export const aiChatAutoSend = gmSignal('aiChatAutoSend', false)
export const aiChatContextMaxChars = gmSignal('aiChatContextMaxChars', 2048)
export const aiChatMaxMessageLength = gmSignal('aiChatMaxMessageLength', 40)
export const aiChatViewerWindow = gmSignal('aiChatViewerWindow', 50)
export const aiChatViewerInterval = gmSignal('aiChatViewerInterval', 10)
export const aiChatTemperature = gmSignal('aiChatTemperature', 0.7)

/** How player frames reach AI 融入: as images (`direct`) or as notes from a caption model (`caption`). */
export type VisionMode = 'direct' | 'caption'
/** Master switch for stream vision (看画面). */
export const visionEnabled = gmSignal('visionEnabled', false)
export const visionMode = gmSignal<VisionMode>('visionMode', 'direct')
/** Max frames per AI 融入 call; clamp with `clampVisionFrames`. */
export const visionMaxFrames = gmSignal('visionMaxFrames', 2)
/** Long edge (px) of uploaded frames; coerce with `resolveVisionEdge`. */
export const visionMaxEdge = gmSignal('visionMaxEdge', 768)
/** Let a big scene change during silence trigger an AI 融入 generation. */
export const visionVisualTrigger = gmSignal('visionVisualTrigger', false)
/** Experimental: send a short clip (`video_url`) instead of frames in direct mode. */
export const visionClipEnabled = gmSignal('visionClipEnabled', false)
/** LLM provider profile id for caption mode; '' = none chosen. */
export const visionCaptionProviderId = gmSignal('visionCaptionProviderId', '')
/** Caption model override; '' = the profile's own `model`. */
export const visionCaptionModel = gmSignal('visionCaptionModel', '')
export const settingsVisionOpen = gmSignal('settingsVisionOpen', false)
/** Caption provider profile, or null when unset or stale. */
export const visionCaptionProvider = computed<LlmProviderProfile | null>(() => {
  const id = visionCaptionProviderId.value
  if (!id) return null
  return llmProviders.value.find(p => p.id === id) ?? null
})

// Speech-to-text settings: provider-specific credentials and models, shared capture and output.
export const sttProvider = gmSignal<SttProvider>('sttProvider', 'soniox')

// --- Soniox (provider-specific) ---
export const sonioxApiKey = gmSignal('sonioxApiKey', '')
// `sonioxModels` caches the fetched /v1/models list (id + optional name) so the dropdown stays populated across reloads without re-hitting Soniox on every mount.
export const sonioxModel = gmSignal('sonioxModel', SONIOX_DEFAULT_MODEL)
export const sonioxModels = gmSignal<SonioxModel[]>('sonioxModels', [])
export const sonioxLanguageHints = gmSignal<string[]>('sonioxLanguageHints', ['zh'])
export const sonioxTranslationEnabled = gmSignal('sonioxTranslationEnabled', false)
export const sonioxTranslationTarget = gmSignal('sonioxTranslationTarget', 'en')

// --- ElevenLabs (provider-specific) ---
export const elevenLabsApiKey = gmSignal('elevenLabsApiKey', '')
export const elevenLabsLanguageCode = gmSignal('elevenLabsLanguageCode', '')
export const elevenLabsMode = gmSignal('elevenLabsMode', ELEVENLABS_DEFAULT_MODEL)
export const elevenLabsTranslationTarget = gmSignal('elevenLabsTranslationTarget', 'en')
export const elevenLabsTranslationVoiceId = gmSignal('elevenLabsTranslationVoiceId', '')
export const elevenLabsTranslationToken = gmSignal('elevenLabsTranslationToken', '')

// --- Deepgram (provider-specific) ---
export const deepgramApiKey = gmSignal('deepgramApiKey', '')
// `deepgramModels` caches the streaming-filtered /v1/models list so the dropdown stays populated across reloads.
export const deepgramModel = gmSignal('deepgramModel', DEEPGRAM_DEFAULT_MODEL)
export const deepgramModels = gmSignal<SttModelOption[]>('deepgramModels', [])
// `multi` = nova-3 multilingual code-switching, else a BCP-47/ISO code. Deepgram has no "auto"; `multi` is the closest for mixed-language streams.
export const deepgramLanguage = gmSignal('deepgramLanguage', 'multi')

// --- Gladia (provider-specific) ---
export const gladiaApiKey = gmSignal('gladiaApiKey', '')
// Fixed Solaria model; an empty language enables automatic detection with code-switching.
export const gladiaLanguage = gmSignal('gladiaLanguage', '')
export const gladiaTranslationEnabled = gmSignal('gladiaTranslationEnabled', false)
export const gladiaTranslationTarget = gmSignal('gladiaTranslationTarget', 'en')

// --- Gemini Live (provider-specific) ---
export const geminiApiKey = gmSignal('geminiApiKey', '')
// '' = Google directly; otherwise a reverse-proxy root, for networks that can't reach Google.
export const geminiBaseUrl = gmSignal('geminiBaseUrl', '')
// Typed freely; `geminiModels` caches compatible Live models as a picker shortcut.
export const geminiModel = gmSignal('geminiModel', GEMINI_DEFAULT_MODEL)
export const geminiModels = gmSignal<SttModelOption[]>('geminiModels', [])
// One BCP-47 code ('' = auto-detect with code-switching).
export const geminiLanguage = gmSignal('geminiLanguage', '')
export const geminiTranslationTarget = gmSignal('geminiTranslationTarget', 'en')

export const openaiTranslationApiKey = gmSignal('openaiTranslationApiKey', '')
export const openaiTranslationTarget = gmSignal('openaiTranslationTarget', 'en')

// --- OpenAI-compatible batch STT (provider-specific) ---
// Not realtime: audio is cut on silence and uploaded per segment. `openaiSttApiKey` stays empty for local servers; the start gate requires the base URL instead.
export const openaiSttBaseUrl = gmSignal('openaiSttBaseUrl', OPENAI_STT_DEFAULT_BASE_URL)
export const openaiSttApiKey = gmSignal('openaiSttApiKey', '')
export const openaiSttModel = gmSignal('openaiSttModel', OPENAI_STT_DEFAULT_MODEL)
export const openaiSttLanguage = gmSignal('openaiSttLanguage', 'zh')
export const openaiSttApi = gmSignal<SttTranslationApi>('openaiSttApi', 'openai')
export const openaiSttTranslationEnabled = gmSignal('openaiSttTranslationEnabled', false)

// --- Shared output / capture (every provider) ---
export const sttAutoSend = gmSignal('sttAutoSend', true)
export const sttMaxLength = gmSignal('sttMaxLength', 40)
export const sttWrapBrackets = gmSignal('sttWrapBrackets', false)
// '' = system default mic; WEB_AUDIO_DEVICE_ID = live-player audio. Validated against live mic list before start so unplugged mics fall back to ''.
export const sttAudioDeviceId = gmSignal('sttAudioDeviceId', '')

// Replacement rules
// Master switch for cloud-synced rules. When off, `applyReplacements` skips the remote layer and auto-sync pauses (local rules unaffected).
export const remoteRulesEnabled = gmSignal('remoteRulesEnabled', false)
export const localGlobalRules = gmSignal<Array<{ from?: string; to?: string }>>('localGlobalRules', [])
export const localRoomRules = gmSignal<Record<string, Array<{ from?: string; to?: string }>>>('localRoomRules', {})
export const remoteKeywords = gmSignal<{
  global?: { keywords?: Record<string, string> }
  rooms?: Array<{ room: string; keywords?: Record<string, string> }>
} | null>('remoteKeywords', null)
export const remoteKeywordsLastSync = gmSignal<number | null>('remoteKeywordsLastSync', null)

export const persistSendState = gmSignal<Record<string, boolean>>('persistSendState', {})

// Runtime state (not GM-persisted)
export const sendMsg = signal(false)
export const sttRunning = signal(false)
export const autoBlendEnabled = signal(false)

// Live metrics from `lib/auto-seek.ts`, kept out of GM so a stale reload value doesn't paint a fake latency before the first tick. `autoSeekCurrentBufferLen` is seconds buffered ahead, holes excluded ≈ live latency; `autoSeekCurrentRate` is the last observed `video.playbackRate`.
export const autoSeekCurrentBufferLen = signal(0)
/** Lowest `autoSeekCurrentBufferLen` over the auto-seek window, the level the target is held at. */
export const autoSeekCurrentBufferLow = signal(0)
export const autoSeekCurrentRate = signal(1)

// Ephemeral STT → AI Chat bridge; `sttEndpointReached` flips on Soniox's `<end>` token. Kept out of GM so a reload mid-stream doesn't leave a stale buffer for the next mount.
export const sttTranscriptBuffer = signal('')
export const sttEndpointReached = signal(false)
/** Wall-clock ms of the first STT chunk since AI 融入 last consumed the transcript; null when none. */
export const sttUtteranceStartedAt = signal<number | null>(null)

let sendStateRestored = false
let autoBlendStateRestored = false

effect(() => {
  const persist = persistSendState.value
  const roomId = cachedRoomId.value
  const sending = sendMsg.value
  if (roomId === null) return
  const key = String(roomId)
  if (persist[key]) {
    if (!sendStateRestored) {
      sendStateRestored = true
      const stored = GM_getValue<Record<string, boolean>>('persistedSendMsg', {})
      if (stored[key]) {
        sendMsg.value = true
        appendLog('🔄 已恢复独轮车运行状态')
      }
      return
    }
    const stored = GM_getValue<Record<string, boolean>>('persistedSendMsg', {})
    GM_setValue('persistedSendMsg', { ...stored, [key]: sending })
  } else {
    const stored = GM_getValue<Record<string, boolean>>('persistedSendMsg', {})
    if (key in stored) {
      const { [key]: _, ...rest } = stored
      GM_setValue('persistedSendMsg', rest)
    }
  }
})

effect(() => {
  const persist = persistAutoBlendState.value
  const roomId = cachedRoomId.value
  const enabled = autoBlendEnabled.value
  if (roomId === null) return
  const key = String(roomId)
  if (persist[key]) {
    if (!autoBlendStateRestored) {
      autoBlendStateRestored = true
      const stored = GM_getValue<Record<string, boolean>>('persistedAutoBlendEnabled', {})
      if (stored[key]) {
        autoBlendEnabled.value = true
        appendLog('🔄 已恢复自动融入运行状态')
      }
      return
    }
    const stored = GM_getValue<Record<string, boolean>>('persistedAutoBlendEnabled', {})
    GM_setValue('persistedAutoBlendEnabled', { ...stored, [key]: enabled })
  } else {
    const stored = GM_getValue<Record<string, boolean>>('persistedAutoBlendEnabled', {})
    if (key in stored) {
      const { [key]: _, ...rest } = stored
      GM_setValue('persistedAutoBlendEnabled', rest)
    }
  }
})

export const cachedStreamerUid = signal<number | null>(null)
export const availableDanmakuColors = signal<string[] | null>(null)

export const cachedEmoticonPackages = signal<BilibiliEmoticonPackage[]>([])

// User-pinned emotes ("收藏" tab). Stores self-contained snapshots (see `FavoriteEmote`) so a room-exclusive emote still renders — grayed out — from a different room.
export const favoriteEmotes = gmSignal<FavoriteEmote[]>('favoriteEmotes', [])

// Fasong tab shared text
export const fasongText = signal('')
