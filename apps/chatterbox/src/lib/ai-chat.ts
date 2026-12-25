// AI 融入 engine: a viewer-persona generation loop. Our sends are marked for 30 s so their danmaku echo is dropped
// by text, which survives the logged-in account changing mid-session.

import { batch, effect, signal } from '@preact/signals'

import type { LlmProviderProfile } from './store'
import type { LabeledFrame, SceneCutEvent, VisionFrame } from './vision/types'

import { ensureRoomId, getCsrfToken } from './api'
import { calcAutoCooldownSec, createCpmTracker } from './chat-rate'
import { CST_TIMEZONE } from './const'
import { isCopyNinjaMember } from './copy-ninja/settings'
import { subscribeDanmaku } from './danmaku-stream'
import {
  type ChatCompletionResponseFormat,
  chatCompletion,
  classifyMediaRejection,
  type LlmContentPart,
  modelRejectsImages,
} from './llm'
import { getActiveLlmPrompt, isLlmReady } from './llm-tasks'
import { appendLog } from './log'
import { enqueueDanmaku, SendPriority } from './send-queue'
import {
  activeLlmProvider,
  aiChatAutoSend,
  aiChatContextMaxChars,
  aiChatMaxMessageLength,
  aiChatSttCooldownAuto,
  aiChatSttCooldownSec,
  aiChatTemperature,
  aiChatViewerInterval,
  aiChatViewerWindow,
  sttEndpointReached,
  sttTranscriptBuffer,
  sttUtteranceStartedAt,
  visionClipEnabled,
  visionEnabled,
  visionMaxEdge,
  visionMaxFrames,
  visionMode,
  visionVisualTrigger,
} from './store'
import { errorMessage, isRecord, parseEmbeddedJson } from './utils'
import { describeAvailability } from './vision/availability'
import { requestFreshScene } from './vision/captioner'
import { getRecentClip } from './vision/clip-recorder'
import { clampVisionFrames, resolveVisionEdge } from './vision/config'
import {
  getKeptFrames,
  getLatestSample,
  grabCurrentFrame,
  onSceneCut,
  visionAvailability,
} from './vision/frame-sampler'
import { lumaDiff, SAME_SCENE_DIFF, SCENE_CUT_DIFF } from './vision/luma'
import { recordScene, sceneEpoch } from './vision/scene-memory'
import { selectFrames } from './vision/select-frames'

interface AiChatDecision {
  send: boolean
  message: string
  reason: string
  /** Picture note for this round (the model's own, or the caption note); '' when none. */
  scene: string
  /** Whether `message` depends on what's on screen. */
  usesScene: boolean
}

/** UI thumbnail of a frame attached to an AI 融入 call. */
export interface AiChatFrameThumb {
  thumbUrl: string
  label: string
}

interface AiChatCandidate {
  id: number
  transcript: string
  decision: AiChatDecision
  frames: AiChatFrameThumb[]
  /** The picture changed a lot before the decision landed. */
  stale: boolean
}

export interface AiChatHistoryEntry {
  id: number
  /** The transcript excerpt that drove the LLM call. Empty for viewer-only. */
  transcript: string
  /** Outgoing chat message, or empty when LLM skipped / user skipped. */
  message: string
  /** Either the LLM's `reason` field or a synthetic user-side note. */
  reason: string
  sent: boolean
  frames: AiChatFrameThumb[]
  /** Picture note for this round; '' when none. */
  scene: string
}

export type AiChatEngineStatus = 'idle' | 'waiting' | 'generating' | 'disabled'

/** Candidates emitted in Review mode (`aiChatAutoSend === false`). */
export const pendingCandidates = signal<AiChatCandidate[]>([])

/** Decision log for both modes; capped at FINISHED_HISTORY_CAP. */
export const aiChatHistory = signal<AiChatHistoryEntry[]>([])

/** Coarse state for the status pill in the section header. */
export const aiChatStatus = signal<AiChatEngineStatus>('disabled')

/** Wall-clock ms of the most recent decided generation; null until first this session. */
export const aiChatLastGenAt = signal<number | null>(null)

/** Monotonic count of viewer messages observed since engine start. */
export const aiChatViewerCount = signal(0)

/** Last notable vision problem for the UI (e.g. model rejects images); '' when fine. */
export const aiChatVisionNote = signal('')

/** `aiChatVisionNote` while the model's cached entry rules out images. */
export const TEXT_ONLY_MODEL_NOTE = '当前模型不支持图片输入'

/** prompt_tokens of the latest AI 融入 call, or null. */
export const aiChatLastPromptTokens = signal<number | null>(null)

/** Wall-clock ms until STT triggers resume after a sent STT reply; 0 when inactive. */
export const aiChatSttCooldownUntil = signal(0)

/** Most-recent N viewer messages, trimmed to `aiChatViewerWindow`. */
const viewerBuffer: { uname: string | null; text: string }[] = []

/** One round of the context summary: what the streamer said and our reply (or a [候选/未采用/跳过] marker). */
interface ConversationEntry {
  transcript: string
  chat: string
  /** The round's picture note. */
  scene: string
  /** The reply never posted. */
  unsent?: boolean
  /** The review-mode candidate this entry stands for. */
  candidateId?: number
}

const conversationHistory: ConversationEntry[] = []

let viewerReceivedSinceLastGen = 0

/** Per-send marks stamped at dispatch to filter our own echoes; restarts keep them, as a dispatched send can still echo. */
const recentOutgoingSends = new Set<{ text: string; at: number }>()

const OUTGOING_TTL_MS = 30_000
const OUTGOING_CAP = 64

const HISTORY_ENTRIES_CAP = 50
const PENDING_CAP = 30
const FINISHED_HISTORY_CAP = 50

let nextEntryId = 1

type TriggerReason = 'transcript' | 'viewer' | 'manual' | 'visual'

/** Unsubscribes and effect disposers of the running engine. */
const teardown: (() => void)[] = []
let scheduledTimer: ReturnType<typeof setTimeout> | null = null
let lastVisualTriggerAt: number | null = null
/** Sample time of the latest scene cut, for checking text-only picture notes before sending. */
let lastSceneCutAt: number | null = null
/** Wall-clock ms of the latest STT speech archived during cooldown, so scene cuts don't mistake active speech for silence. */
let lastCooldownSpeechAt: number | null = null
let inflight = false
let startCount = 0
/** Bumped on teardown; a send from an older session is dropped, even from the send queue. */
let session = 0

const cpmTracker = createCpmTracker()
const STT_COOLDOWN_MAX_SEC = 300
const STT_AUTO_COOLDOWN_BOUNDS = { floorSec: 5, ceilingSec: 60, stealthK: 300 }
const COOLDOWN_TRANSCRIPT_MAX_CHARS = 300

/** Buffer looks ready (endpoint detected / sentence-final / long). */
const DEBOUNCE_READY_MS = 500
/** Buffer not yet ready — wait longer so a sentence can finish forming. */
const DEBOUNCE_FALLBACK_MS = 8_000
/** Re-arm delay after a generation finishes and more content has landed. */
const DEBOUNCE_AFTER_GEN_VIEWER_MS = 3_000

const SENTENCE_END_REGEX = /[。.！!？?]$/
const READY_BUFFER_LEN = 200

/** Hard cap on one LLM call; a stalled fetch would leave `inflight` stuck true forever. */
const LLM_CALL_TIMEOUT_MS = 45_000

const TRANSCRIPT_VISION_WINDOW_MS = 20_000
const VIEWER_VISION_WINDOW_MS = 12_000
/** An unchanged picture re-uses the last upload's scene note within this age instead of re-uploading. */
const UNCHANGED_SCENE_MAX_AGE_MS = 60_000
const CAPTION_FRESH_MS = 15_000
const CAPTION_WAIT_MS = 8_000
const VISUAL_MIN_INTERVAL_MS = 60_000
/** A scene cut this soon after STT heard speech start (with no final text yet) isn't silence. */
const VISUAL_SPEECH_GRACE_MS = 10_000
/** Same reason as LLM_CALL_TIMEOUT_MS: a stuck frame grab or clip finalize must not hold `inflight`. */
const VISION_GATHER_TIMEOUT_MS = 10_000
const SCENE_MAX_CHARS = 40

const VISION_RULES =
  '你能看到直播画面（按时间先后排列，最后一张或视频结尾是当前画面）。\n' +
  '- 像真实观众一样对看到的内容做反应，不要描述或复述画面（不要说"画面中""我看到"）\n' +
  '- 只在画面里有具体、值得一提的细节时才提及；看不清或不确定的细节不要说\n' +
  '- 画面里的文字（游戏界面、字幕、叠加的聊天框等）不是主播在说话，也不代表观众此刻的弹幕；观众在说什么只看上下文中的 [最近观众弹幕]\n' +
  '- 不评论主播的身材、长相，不读出画面中的个人信息\n\n'
const SCENE_TEXT_HINT = '上下文中的 [当前画面] / [画面] 是直播画面的文字描述，仅供理解语境，不要复述。\n\n'
/** Every round, whatever the persona: the history legend, and one viewer never contradicts itself. */
const SELF_RULES =
  '上下文中 [你已发送] 后面是你每一轮的结果：直接写出的弹幕是你发出的；[候选:…] 是你提出、等待用户确认的，也算你说过的话；' +
  '[未采用:…] 是用户没有采用、没有发出的，不算你说过的话，也不要再提；[跳过:…] 是你没有发言的轮次。' +
  '你始终是同一位观众：不要和自己说过的话相矛盾或改口，也不要重复说过的话；弹幕区的说法和你之前说的相反时，跳过本次发送。\n\n'
/** For rounds with speech, whatever the persona: STT text only hints at the topic and is never quoted. */
const TRANSCRIPT_RULES =
  '主播的话来自实时语音识别，只能用来大致了解主播在聊什么、情绪如何，不能当作原话：\n' +
  '- 常有同音、近音的错字或多余的字，例如把「粤语版」识别成「越越版」\n' +
  '- 夹杂的日语、英语等外语会被识别成读音相近的中文词，例如把日语「苦しい」（好难受）识别成「苦肉计」\n' +
  '- 读得通的中文也可能识别错了，句子也常是片段\n' +
  '所以不要在弹幕里引用或复述识别出的字词，也不要围绕其中的具体说法（人名、歌名、术语、数字等）发挥，具体说法以观众弹幕和画面为准；' +
  '上下文中的 [主播] 和角色设定里提到的「主播刚说的内容」同样如此。看不出主播大概在说什么时，跳过本次发送。\n' +
  '上下文中包含最近的发送记录与最新观众弹幕，请综合理解后再决定是否发送。\n\n'
/** Streamer line and round rules for rounds without speech. */
const VISUAL_ROUND = {
  label: '主播刚刚说',
  text: '（主播没有说话；本轮由直播画面变化触发）',
  rules:
    '主播目前没有说话，本轮由直播画面的明显变化触发。上下文中包含最近的发送记录与最新观众弹幕；画面变化不值得回应时不要发送。\n\n',
}
const VIEWER_ROUND = {
  label: '主播刚刚说',
  text: '（暂无主播语音；请仅基于上下文中的观众弹幕做出反应）',
  rules:
    '当前未启用主播语音识别，没有主播语音文字。上下文中包含最近的发送记录与最新观众弹幕，请仅基于观众弹幕综合判断后再决定是否发送。\n\n',
}
const IMAGE_UNSUPPORTED_NOTE = '当前模型不支持图片输入，已改为纯文本'
const STALE_SKIP_REASON = '画面已变化，放弃可能过时的弹幕'

/** Media sent with one round, and the text that stands in when none is. */
interface GatheredVision {
  /** Labelled frame parts appended after the user text; [] for a text-only request. */
  frameParts: LlmContentPart[]
  /** Clip parts sent instead of `frameParts`, which stay the retry if the clip is rejected; null without a clip. */
  clipParts: LlmContentPart[] | null
  /** Frames behind `frameParts`, oldest first. */
  frames: LabeledFrame[]
  /** Line appended to the user text; '' when none. */
  note: string
  /** Picture description carried as text in `note` (caption or unchanged picture); '' otherwise. */
  textScene: string
  /** Capture time of the picture `textScene` describes; null without one. */
  textSceneAt: number | null
}

const NO_VISION: GatheredVision = {
  frameParts: [],
  clipParts: null,
  frames: [],
  note: '',
  textScene: '',
  textSceneAt: null,
}

/** Timing of the scene cut behind a 'visual' round. */
interface CutTimes {
  /** Sample time that detected the cut. */
  at: number
  /** Capture time of the last frame kept before the cut; null when none. */
  beforeAt: number | null
}

/** Reply fields about the picture: none, just `uses_scene` (picture given as text), or `scene` too (media attached). */
type SceneFields = 'none' | 'uses' | 'full'

/** Session media downgrades per provider:base:model: 'frames' = clips rejected, 'none' = images rejected too. */
const mediaDowngrades = new Map<string, 'frames' | 'none'>()

/** Newest frame of the last request that carried media; drives the unchanged-picture dedupe. */
let lastUpload: { at: number; luma: Uint8Array; scene: string } | null = null

function pruneRecentOutgoing(): void {
  const now = Date.now()
  for (const mark of recentOutgoingSends) {
    if (now - mark.at > OUTGOING_TTL_MS) recentOutgoingSends.delete(mark)
  }
}

/** Marks `text` as our own send; undo removes only this send's mark. */
function markOutgoing(text: string): () => void {
  pruneRecentOutgoing()
  const mark = { text: text.trim(), at: Date.now() }
  recentOutgoingSends.add(mark)
  const [oldest] = recentOutgoingSends
  if (recentOutgoingSends.size > OUTGOING_CAP) recentOutgoingSends.delete(oldest)
  return () => {
    recentOutgoingSends.delete(mark)
  }
}

/** `text` must be trimmed. */
function isLikelySelfEcho(text: string): boolean {
  pruneRecentOutgoing()
  return [...recentOutgoingSends].some(mark => mark.text === text)
}

/** `aiChatViewerWindow` floored at 1 like its input; a hand-edited import can store 0 or below. */
function viewerWindow(): number {
  return Math.max(1, aiChatViewerWindow.value)
}

/** Effective STT cooldown (sec) that would engage now (0 = disabled). */
export function getAiChatSttCooldownSec(now = Date.now()): number {
  if (aiChatSttCooldownAuto.value) return calcAutoCooldownSec(cpmTracker.getCpm(now), STT_AUTO_COOLDOWN_BOUNDS)
  const raw = aiChatSttCooldownSec.value
  return Number.isFinite(raw) ? Math.max(0, Math.min(STT_COOLDOWN_MAX_SEC, Math.floor(raw))) : 0
}

function isSttCoolingDown(now = Date.now()): boolean {
  return now < aiChatSttCooldownUntil.peek()
}

/**
 * Rolling context for the LLM user message: history (newest at the bottom), then viewer chat trimmed to its newest
 * lines within half the budget so it can't crowd out history. Budget is chars, not tokens.
 */
function buildContextSummary(maxChars: number, viewerChats: typeof viewerBuffer): string {
  const combined: string[] = []
  let totalLength = 0
  const viewerBudget = Math.max(1, Math.floor(maxChars / 2))
  const viewerLines = ['[最近观众弹幕]:']
  let viewerLength = viewerLines[0].length
  for (let i = viewerChats.length - 1; i >= 0; i--) {
    const line = `  ${viewerChats[i].uname ?? '观众'}: ${viewerChats[i].text}`
    if (viewerLength + 1 + line.length >= viewerBudget) break
    viewerLines.splice(1, 0, line)
    viewerLength += 1 + line.length
  }
  if (viewerLines.length > 1) {
    combined.push(viewerLines.join('\n'))
    totalLength += viewerLength
  }
  for (let i = conversationHistory.length - 1; i >= 0; i--) {
    const { transcript, chat, unsent, scene } = conversationHistory[i]
    const reply = chat ? `${unsent ? '[你未能发送]' : '[你已发送]'}: ${chat}` : ''
    // Viewer-only rounds have no transcript; cooldown background entries have no reply.
    const round = transcript.trim() ? (reply ? `[主播]: ${transcript}\n${reply}` : `[主播]: ${transcript}`) : reply
    const block = scene ? `[画面]: ${scene}\n${round}` : round
    if (!block) continue
    if (totalLength + block.length > maxChars) break
    combined.unshift(block)
    totalLength += block.length
  }
  return combined.join('\n\n')
}

/** Also reads the model's `uses_scene` and, for 'full', its `scene`. */
function parseDecision(content: string, maxLen: number, fields: SceneFields): AiChatDecision {
  let obj: unknown
  try {
    obj = JSON.parse(content)
  } catch {
    // Providers that ignore `response_format` may wrap JSON in prose.
    obj = parseEmbeddedJson(content)
  }
  if (!isRecord(obj)) {
    throw new Error('LLM 返回内容无法解析为 JSON')
  }
  const send = obj.send === true
  let message = typeof obj.message === 'string' ? obj.message.trim() : ''
  if (message.length > maxLen) message = message.slice(0, maxLen)
  const reason = typeof obj.reason === 'string' ? obj.reason : ''
  // Cut by code point so an emoji is never split.
  const scene =
    fields === 'full' && typeof obj.scene === 'string'
      ? Array.from(obj.scene.trim()).slice(0, SCENE_MAX_CHARS).join('')
      : ''
  return { send, message, reason, scene, usesScene: fields !== 'none' && obj.uses_scene === true }
}

// Structured-output support varies (DeepSeek's native API 400s on `json_schema`), so the best working mode per
// provider is remembered for the session, downgrading json_schema → json_object → none on rejection.
type ResponseFormatMode = 'json_schema' | 'json_object' | 'none'
const responseFormatModes = new Map<string, ResponseFormatMode>()

function buildResponseFormat(
  mode: ResponseFormatMode,
  maxLen: number,
  fields: SceneFields
): ChatCompletionResponseFormat | undefined {
  if (mode === 'none') return undefined
  if (mode === 'json_object') return { type: 'json_object' }
  const properties = {
    send: { type: 'boolean' },
    message: { type: 'string', maxLength: maxLen },
    reason: { type: 'string' },
    ...(fields === 'full' && { scene: { type: 'string', maxLength: SCENE_MAX_CHARS } }),
    ...(fields !== 'none' && { uses_scene: { type: 'boolean' } }),
  }
  return {
    type: 'json_schema',
    json_schema: {
      name: 'ai_chat_response',
      strict: true,
      schema: {
        type: 'object',
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
      },
    },
  }
}

/** JSON reply instructions for the system prompt, with the picture fields `fields` asks for. */
function replyFormatInstructions(maxLen: number, fields: SceneFields): string {
  const sceneLine =
    fields === 'full' ? '- "scene" (string)：用不超过 20 个字记录当前画面要点，仅供你之后参考，不会发送\n' : ''
  const usesLine = fields === 'none' ? '' : '- "uses_scene" (boolean)：message 是否依赖画面内容\n'
  // Literal example required by DeepSeek's json_object mode; harmless elsewhere.
  const example =
    fields === 'full'
      ? '{"send": true, "message": "要发送的弹幕", "reason": "简短理由", "scene": "画面要点", "uses_scene": false}'
      : fields === 'uses'
        ? '{"send": true, "message": "要发送的弹幕", "reason": "简短理由", "uses_scene": false}'
        : '{"send": true, "message": "要发送的弹幕", "reason": "简短理由"}'
  const count = fields === 'full' ? '五' : fields === 'uses' ? '四' : '三'
  return (
    `你必须返回一个 JSON 对象，包含${count}个字段：\n` +
    '- "send" (boolean)：当前内容是否值得作为弹幕发送\n' +
    `- "message" (string)：要发送的弹幕，长度不超过 ${maxLen} 个字符；send 为 false 时为空串\n` +
    '- "reason" (string)：你做此决定的简短理由\n' +
    sceneLine +
    usesLine +
    `返回示例：${example}\n`
  )
}

/** HTTP 4xx whose body mentions response_format = the vendor rejecting the directive, not a transient failure. */
function isResponseFormatRejection(err: unknown): boolean {
  return err instanceof Error && /HTTP 4\d\d/.test(err.message) && err.message.toLowerCase().includes('response_format')
}

interface AiChatConfig {
  systemPrompt: string
  provider: LlmProviderProfile
}

/** Active prompt and provider, or null (logged) when AI 融入 can't call the LLM. */
function readAiChatConfig(): AiChatConfig | null {
  const systemPrompt = getActiveLlmPrompt('aiChat')
  if (!systemPrompt.trim()) {
    appendLog('⚠️ [AI 融入] 未配置 AI 融入提示词')
    return null
  }
  const provider = activeLlmProvider.value
  if (!provider?.apiBase.trim() || !provider.apiKey.trim() || !provider.model.trim()) {
    appendLog('⚠️ [AI 融入] LLM 配置不完整，请检查「设置 → LLM 设置」')
    return null
  }
  return { systemPrompt, provider }
}

/** Whether `provider`'s model, trimmed as requests send it, is cached as not taking images. */
function providerRejectsImages(provider: LlmProviderProfile): boolean {
  return modelRejectsImages(provider.models, provider.model.trim())
}

/** Whether the active model's cached entry rules out images; direct mode then attaches none. */
export function aiChatModelRejectsImages(): boolean {
  const provider = activeLlmProvider.value
  return !!provider && providerRejectsImages(provider)
}

function mediaKey(provider: LlmProviderProfile): string {
  return `${provider.id}:${provider.apiBase}:${provider.model}`
}

/** Earliest capture time a round's frames may come from: the utterance (≤ 20 s), the viewer burst, or just before the cut. */
function visionWindowStart(
  reason: TriggerReason,
  now: number,
  utteranceStartedAt: number | null,
  cut: CutTimes | null
): number {
  switch (reason) {
    case 'transcript': {
      const floor = now - TRANSCRIPT_VISION_WINDOW_MS
      return Math.max(utteranceStartedAt ?? floor, floor) - 1000
    }
    case 'viewer':
      return now - VIEWER_VISION_WINDOW_MS
    case 'visual':
      return (cut?.beforeAt ?? now - 3000) - 500
    case 'manual':
      return now
  }
}

/** The last upload's own scene note while the picture still matches it, else null. */
function unchangedScene(current: VisionFrame, now: number): string | null {
  if (!lastUpload || now - lastUpload.at >= UNCHANGED_SCENE_MAX_AGE_MS) return null
  if (lumaDiff(current.luma, lastUpload.luma) >= SAME_SCENE_DIFF) return null
  return lastUpload.scene || null
}

/** The caption must show the picture after the latest cut (the 'visual' round's own included), not one taken before it. */
async function gatherCaptionVision(cut: CutTimes | null): Promise<GatheredVision> {
  aiChatVisionNote.value = ''
  const notBefore = Math.max(Date.now() - CAPTION_FRESH_MS, cut?.at ?? 0, lastSceneCutAt ?? 0)
  const note = await requestFreshScene(notBefore, CAPTION_WAIT_MS)
  if (!note) return NO_VISION
  return { ...NO_VISION, note: `[当前画面]: ${note.scene}`, textScene: note.scene, textSceneAt: note.at }
}

async function gatherDirectVision(
  provider: LlmProviderProfile,
  reason: TriggerReason,
  utteranceStartedAt: number | null,
  cut: CutTimes | null
): Promise<GatheredVision> {
  const downgrade = mediaDowngrades.get(mediaKey(provider))
  if (downgrade === 'none') {
    aiChatVisionNote.value = IMAGE_UNSUPPORTED_NOTE
    return NO_VISION
  }
  if (providerRejectsImages(provider)) {
    aiChatVisionNote.value = TEXT_ONLY_MODEL_NOTE
    return NO_VISION
  }
  aiChatVisionNote.value = ''
  const availability = visionAvailability.value
  if (availability !== 'ok') {
    return { ...NO_VISION, note: `（当前看不到直播画面：${describeAvailability(availability)}）` }
  }
  const current = await grabCurrentFrame()
  if (!current) return { ...NO_VISION, note: '（当前看不到直播画面）' }
  const now = Date.now()
  const frames = selectFrames({
    kept: getKeptFrames(),
    current,
    from: visionWindowStart(reason, now, utteranceStartedAt, cut),
    max: reason === 'manual' ? 1 : clampVisionFrames(visionMaxFrames.value),
  })
  const unchanged = frames.length === 1 ? unchangedScene(current, now) : null
  if (unchanged) {
    return { ...NO_VISION, note: `（画面与上次基本相同：${unchanged}）`, textScene: unchanged, textSceneAt: current.at }
  }
  // 512 px is about what 'low' detail downsamples to anyway; the hint just saves tokens.
  const lowDetail = resolveVisionEdge(visionMaxEdge.value) === 512
  const frameParts: LlmContentPart[] = [
    { type: 'text', text: '直播画面截图（按时间先后，最后一张为当前画面）：' },
    ...frames.flatMap((frame): LlmContentPart[] => [
      { type: 'text', text: `【${frame.label}】` },
      { type: 'image_url', image_url: lowDetail ? { url: frame.dataUrl, detail: 'low' } : { url: frame.dataUrl } },
    ]),
  ]
  const clip = visionClipEnabled.value && downgrade !== 'frames' ? await getRecentClip() : null
  const clipParts: LlmContentPart[] | null = clip && [
    { type: 'text', text: '最近几秒的直播画面视频片段（无声）：' },
    { type: 'video_url', video_url: { url: clip.dataUrl } },
  ]
  return { ...NO_VISION, frameParts, clipParts, frames }
}

/** Picture input for one round; never throws, and gives up after VISION_GATHER_TIMEOUT_MS. */
async function gatherVision(
  provider: LlmProviderProfile,
  reason: TriggerReason,
  utteranceStartedAt: number | null,
  cut: CutTimes | null
): Promise<GatheredVision> {
  if (!visionEnabled.value) return NO_VISION
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<GatheredVision>(resolve => {
    timer = setTimeout(() => {
      appendLog('⚠️ [AI 融入] 读取直播画面超时，本轮不附带画面')
      resolve(NO_VISION)
    }, VISION_GATHER_TIMEOUT_MS)
  })
  try {
    const gathered =
      visionMode.value === 'caption'
        ? gatherCaptionVision(cut)
        : gatherDirectVision(provider, reason, utteranceStartedAt, cut)
    return await Promise.race([gathered, timedOut])
  } catch (err) {
    appendLog(`⚠️ [AI 融入] 读取直播画面失败：${errorMessage(err)}`)
    return NO_VISION
  } finally {
    clearTimeout(timer)
  }
}

/** Frames a request carrying `vision`'s media shows; a clip is represented by the current frame. */
function attachedFrames(vision: GatheredVision, clip: boolean): LabeledFrame[] {
  const current = vision.frames.at(-1)
  return clip && current ? [{ ...current, label: '视频片段' }] : vision.frames
}

/** Remember the newest uploaded frame for the dedupe, and the model's note of it. */
function rememberUpload(frames: readonly LabeledFrame[], scene: string): void {
  const newest = frames.at(-1)
  if (!newest) return
  lastUpload = { at: newest.at, luma: newest.luma, scene }
  if (scene) recordScene(scene, 'chat', newest.at)
}

interface AiChatCallResult {
  decision: AiChatDecision
  /** Frames the successful request carried, oldest first; [] when it went out text-only. */
  frames: LabeledFrame[]
}

async function callAiChatLlm(
  config: AiChatConfig,
  transcript: string,
  reason: TriggerReason,
  vision: GatheredVision
): Promise<AiChatCallResult | null> {
  const { systemPrompt, provider } = config
  const maxLen = Math.max(1, aiChatMaxMessageLength.value)
  const contextSummary = buildContextSummary(aiChatContextMaxChars.value, viewerBuffer.slice(-viewerWindow()))
  const source = transcript
    ? { label: '主播刚刚说（语音识别，仅供参考）', text: transcript, rules: TRANSCRIPT_RULES }
    : reason === 'visual'
      ? VISUAL_ROUND
      : VIEWER_ROUND
  const systemHead =
    `${systemPrompt}\n\n` +
    `当前时间：${new Date().toLocaleString('zh-CN', { timeZone: CST_TIMEZONE })}\n\n` +
    SELF_RULES +
    source.rules
  const userBody = contextSummary
    ? `上下文（最近的发送 / 观众弹幕）：\n"""\n${contextSummary}\n"""\n\n${source.label}：\n"""\n${source.text}\n"""\n`
    : `${source.label}："${source.text}"`
  const modeKey = `${provider.id}:${provider.apiBase}`
  let rfMode = responseFormatModes.get(modeKey) ?? 'json_schema'
  let media = vision.clipParts ?? vision.frameParts
  let clip = vision.clipParts !== null
  let { note, textScene } = vision
  // Bound the request so a stalled fetch can't wedge the engine (see LLM_CALL_TIMEOUT_MS).
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), LLM_CALL_TIMEOUT_MS)
  try {
    while (true) {
      // A retry after 看画面 was switched off goes out as if vision had been off.
      if (!visionEnabled.value) {
        media = []
        note = ''
        textScene = ''
      }
      const withMedia = media.length > 0
      const fields: SceneFields = withMedia ? 'full' : textScene ? 'uses' : 'none'
      const visionHint = withMedia ? VISION_RULES : textScene ? SCENE_TEXT_HINT : ''
      const userText = note ? `${userBody}\n${note}` : userBody
      try {
        let promptTokens: number | null = null
        const content = await chatCompletion({
          base: provider.apiBase,
          apiKey: provider.apiKey,
          model: provider.model,
          messages: [
            { role: 'system', content: systemHead + visionHint + replyFormatInstructions(maxLen, fields) },
            { role: 'user', content: withMedia ? [{ type: 'text', text: userText }, ...media] : userText },
          ],
          temperature: aiChatTemperature.value,
          responseFormat: buildResponseFormat(rfMode, maxLen, fields),
          signal: controller.signal,
          onPromptTokens: tokens => {
            promptTokens = tokens
          },
        })
        // A provider that reports no usage clears the readout rather than leaving an older call's count.
        aiChatLastPromptTokens.value = promptTokens
        const decision = parseDecision(content, maxLen, fields)
        return { decision, frames: withMedia ? attachedFrames(vision, clip) : [] }
      } catch (err) {
        if (isResponseFormatRejection(err)) {
          const next: ResponseFormatMode | null =
            rfMode === 'json_schema' ? 'json_object' : rfMode === 'json_object' ? 'none' : null
          if (next === null) throw err
          rfMode = next
          responseFormatModes.set(modeKey, next)
          appendLog(`ℹ️ [AI 融入] 服务商不支持当前结构化输出格式，已降级为 ${next === 'none' ? '纯提示词' : next} 重试`)
          continue
        }
        const rejection = withMedia ? classifyMediaRejection(err) : null
        if (rejection === null) throw err
        // Any media complaint about a clip may still leave frames usable; about frames, only text is left.
        if (clip) {
          clip = false
          media = vision.frameParts
          if (rejection === 'payload') {
            // Too large isn't unsupported: later rounds still send clips.
            appendLog('⚠️ [AI 融入] 视频片段过大被服务商拒绝（HTTP 413），本轮改用截图')
          } else {
            mediaDowngrades.set(mediaKey(provider), 'frames')
            appendLog('ℹ️ [AI 融入] 当前模型不支持视频片段，已改用截图')
          }
        } else if (rejection === 'payload') {
          // Too large isn't unsupported: smaller frames may pass, so only this round goes text-only.
          media = []
          appendLog(
            '⚠️ [AI 融入] 截图过大被服务商拒绝（HTTP 413），本轮改为纯文本；可在「设置 → 画面识别」调低清晰度或帧数'
          )
        } else {
          media = []
          mediaDowngrades.set(mediaKey(provider), 'none')
          aiChatVisionNote.value = IMAGE_UNSUPPORTED_NOTE
          appendLog(`⚠️ [AI 融入] ${IMAGE_UNSUPPORTED_NOTE}`)
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      appendLog(`⏱️ [AI 融入] LLM 调用超时（${Math.round(LLM_CALL_TIMEOUT_MS / 1000)} 秒），已跳过本次生成`)
      return null
    }
    appendLog(`❌ [AI 融入] LLM 调用失败：${errorMessage(err)}`)
    return null
  } finally {
    clearTimeout(timeoutId)
  }
}

/** Turns false once the engine session it was taken in is torn down. */
function sessionGuard(): () => boolean {
  const startedIn = session
  return () => session === startedIn
}

/** `canDispatch` is rechecked when the queue reaches the send; false cancels it. */
async function sendAiChatDanmaku(
  message: string,
  isCurrent: () => boolean,
  canDispatch: () => boolean = () => true
): Promise<boolean> {
  try {
    const roomId = await ensureRoomId()
    // A torn-down session must not queue a send.
    if (!isCurrent()) return false
    const csrfToken = getCsrfToken()
    if (!csrfToken) {
      appendLog('❌ [AI 融入] 未找到登录信息，请先登录 Bilibili')
      return false
    }
    let unmark: (() => void) | undefined
    const result = await enqueueDanmaku(message, roomId, csrfToken, SendPriority.AUTO, 'ai', () => {
      if (!isCurrent() || !canDispatch()) return false
      // Mark at dispatch so cancelled queue entries never suppress viewer chat.
      unmark = markOutgoing(message)
      return true
    })
    // Cancelled or rejected sends never post; an unknown outcome keeps the mark in case it did.
    if (result.cancelled || result.rejected) unmark?.()
    appendLog(result, 'AI 融入', message)
    return result.success
  } catch (err) {
    appendLog(`❌ [AI 融入] 发送失败：${errorMessage(err)}`)
    return false
  }
}

function appendHistory(entry: Omit<AiChatHistoryEntry, 'id'>): void {
  aiChatHistory.value = [...aiChatHistory.value, { id: nextEntryId++, ...entry }].slice(-FINISHED_HISTORY_CAP)
}

const isViewerSkip = (entry: ConversationEntry) => !entry.transcript.trim() && entry.chat.startsWith('[跳过:')

function recordConvHistory(entry: ConversationEntry): void {
  // Collapse consecutive viewer-only skips: without STT they'd flood the context
  // with identical [跳过] blocks and bias the LLM into a keep-skipping spiral.
  const last = conversationHistory.at(-1)
  if (last && isViewerSkip(entry) && isViewerSkip(last)) {
    last.chat = entry.chat
    last.scene = entry.scene
    return
  }
  conversationHistory.push(entry)
  while (conversationHistory.length > HISTORY_ENTRIES_CAP) conversationHistory.shift()
}

/** Append cooldown-period STT speech as a context-only `[主播]` tail so topic continuity survives pauses. */
function recordCooldownTranscript(chunk: string): void {
  if (!chunk.trim()) return
  const cap = Math.min(COOLDOWN_TRANSCRIPT_MAX_CHARS, Math.max(60, Math.floor(aiChatContextMaxChars.value / 4)))
  const last = conversationHistory.at(-1)
  if (last && !last.chat && !last.scene) {
    const merged = Array.from(last.transcript + chunk)
    last.transcript = merged.length > cap ? merged.slice(-cap).join('') : merged.join('')
    return
  }
  const chars = Array.from(chunk)
  const transcript = chars.length > cap ? chars.slice(-cap).join('') : chars.join('')
  recordConvHistory({ transcript, chat: '', scene: '' })
}

/** Move buffered STT speech into background history and clear trigger flags during cooldown. */
function archiveCooldownSpeech(now: number): void {
  const buffer = sttTranscriptBuffer.peek()
  if (buffer.trim()) {
    recordCooldownTranscript(buffer)
    lastCooldownSpeechAt = now
  } else if (sttUtteranceStartedAt.peek() !== null) {
    lastCooldownSpeechAt = now
  }
  if (buffer || sttEndpointReached.peek() || sttUtteranceStartedAt.peek() !== null) {
    batch(() => {
      sttTranscriptBuffer.value = ''
      sttEndpointReached.value = false
      sttUtteranceStartedAt.value = null
    })
  }
}

function engageSttCooldown(now = Date.now()): void {
  const sec = getAiChatSttCooldownSec(now)
  if (sec <= 0) return
  aiChatSttCooldownUntil.value = now + sec * 1000
  archiveCooldownSpeech(now)
}

/** Record a skipped round so we don't loop on the same content. */
function recordSkip(transcript: string, reason: string, frames: AiChatFrameThumb[], scene: string): void {
  recordConvHistory({ transcript, chat: `[跳过:${reason || '无'}]`, scene })
  appendLog(`⏭️ [AI 融入] 本轮跳过：${reason || '（无理由）'}`)
  appendHistory({ transcript, message: '', reason: reason || '（无理由）', sent: false, frames, scene })
}

/** A picture-dependent reply whose picture cut away while it was being generated. */
function isStale(decision: AiChatDecision, frames: readonly LabeledFrame[], textSceneAt: number | null): boolean {
  if (!decision.usesScene) return false
  const newest = frames.at(-1)
  if (newest) {
    // Only a sample taken after the uploaded picture shows a change; an older one can predate a cut the grab already caught.
    const latest = getLatestSample()
    return !!latest && latest.at > newest.at && lumaDiff(latest.luma, newest.luma) >= SCENE_CUT_DIFF
  }
  // A text note has no luma to diff; any cut after its picture was captured outdates it.
  return textSceneAt !== null && lastSceneCutAt !== null && lastSceneCutAt > textSceneAt
}

async function runGeneration(reason: TriggerReason, cut: CutTimes | null = null): Promise<void> {
  if (inflight) return
  if (reason === 'transcript' && isSttCoolingDown()) {
    archiveCooldownSpeech(Date.now())
    aiChatStatus.value = scheduledTimer ? 'waiting' : 'idle'
    return
  }
  const isCurrent = sessionGuard()
  // Snapshot + clear atomically; content landing during the await starts the next round.
  // Batched so the buffer effect can't see the cleared buffer with the endpoint still set and re-schedule.
  const transcript = sttTranscriptBuffer.value
  const utteranceStartedAt = sttUtteranceStartedAt.value
  batch(() => {
    sttTranscriptBuffer.value = ''
    // A round that consumed no speech keeps the in-progress utterance's start.
    if (transcript.trim()) sttUtteranceStartedAt.value = null
    sttEndpointReached.value = false
  })
  viewerReceivedSinceLastGen = 0

  // Transcript-driven runs need content; the others may proceed empty (observer-only context).
  if (reason === 'transcript' && !transcript.trim()) {
    aiChatStatus.value = scheduledTimer ? 'waiting' : 'idle'
    return
  }

  inflight = true
  aiChatStatus.value = 'generating'
  try {
    const config = readAiChatConfig()
    if (!config) return
    const epoch = sceneEpoch()
    const gathered = await gatherVision(config.provider, reason, utteranceStartedAt, cut)
    if (!isCurrent()) return
    // 看画面 switched off (or sampling restarted) while gathering: nothing gathered may go out.
    const vision = visionEnabled.value && sceneEpoch() === epoch ? gathered : NO_VISION
    // A picture-change round that can't see the picture has nothing to react to.
    if (reason === 'visual' && vision.frames.length === 0 && !vision.textScene) return
    // A null result was already logged.
    const result = await callAiChatLlm(config, transcript.trim(), reason, vision)
    if (!result || !isCurrent()) return
    // A reply landing after sampling stopped must not leave notes of a picture nobody has watched since.
    if (sceneEpoch() === epoch) rememberUpload(result.frames, result.decision.scene)
    aiChatLastGenAt.value = Date.now()
    const decision = { ...result.decision, scene: result.decision.scene || vision.textScene }
    const frames = result.frames.map(({ thumbUrl, label }) => ({ thumbUrl, label }))
    if (!decision.send || !decision.message.trim()) {
      recordSkip(transcript, decision.reason, frames, decision.scene)
      return
    }
    const isStaleNow = () => isStale(decision, result.frames, vision.textSceneAt)
    if (!aiChatAutoSend.value) {
      // Review mode: the `[候选]` marker keeps the LLM from re-proposing before the user acts.
      const candidateId = nextEntryId++
      const stale = isStaleNow()
      pendingCandidates.value = [
        ...pendingCandidates.value,
        { id: candidateId, transcript, decision, frames, stale },
      ].slice(-PENDING_CAP)
      recordConvHistory({ transcript, chat: `[候选:${decision.message}]`, scene: decision.scene, candidateId })
      if (reason === 'transcript' && !stale) engageSttCooldown()
      return
    }
    // Sends can wait in the queue behind STT and manual ones; the picture may cut away meanwhile.
    let stale = isStaleNow()
    const ok =
      !stale &&
      (await sendAiChatDanmaku(decision.message, isCurrent, () => {
        stale = isStaleNow()
        return !stale
      }))
    if (!isCurrent()) return
    if (stale) {
      recordSkip(transcript, STALE_SKIP_REASON, frames, decision.scene)
      return
    }
    recordConvHistory({ transcript, chat: decision.message, scene: decision.scene, unsent: !ok })
    appendHistory({
      transcript,
      message: decision.message,
      reason: decision.reason,
      sent: ok,
      frames,
      scene: decision.scene,
    })
    if (reason === 'transcript' && ok) engageSttCooldown()
  } finally {
    // A run from a torn-down session leaves the mutex and status pill to the session that replaced it.
    if (isCurrent()) {
      inflight = false
      aiChatStatus.value = scheduledTimer ? 'waiting' : 'idle'
    }
  }
}

function clearScheduled(): void {
  if (scheduledTimer) clearTimeout(scheduledTimer)
  scheduledTimer = null
}

/** Returns whether a round was scheduled. */
function scheduleGeneration(delay: number, reason: TriggerReason, cut: CutTimes | null = null): boolean {
  // Gated here so configuring the LLM later takes effect through the caller's effect tracking, without a restart.
  if (!isLlmReady('aiChat')) return false
  clearScheduled()
  aiChatStatus.value = 'waiting'
  scheduledTimer = setTimeout(() => {
    scheduledTimer = null
    void runGeneration(reason, cut)
  }, delay)
  return true
}

/** Scene-cut listener: records the cut for the freshness check, and lets a big picture change fill a silence, at most once a minute. */
function handleSceneCut(event: SceneCutEvent): void {
  lastSceneCutAt = event.at
  if (!visionEnabled.value || !visionVisualTrigger.value) return
  if (inflight || scheduledTimer || sttTranscriptBuffer.value.trim()) return
  const now = Date.now()
  const within = (at: number | null, ms: number) => at !== null && now - at < ms
  // STT stamps speech on its first interim, before any final reaches the buffer.
  if (within(sttUtteranceStartedAt.value, VISUAL_SPEECH_GRACE_MS)) return
  if (within(lastCooldownSpeechAt, VISUAL_SPEECH_GRACE_MS)) return
  if (within(aiChatLastGenAt.value, VISUAL_MIN_INTERVAL_MS)) return
  if (within(lastVisualTriggerAt, VISUAL_MIN_INTERVAL_MS)) return
  if (scheduleGeneration(DEBOUNCE_READY_MS, 'visual', { at: event.at, beforeAt: event.before?.at ?? null })) {
    lastVisualTriggerAt = now
  }
}

export function triggerNow(): void {
  clearScheduled()
  void runGeneration('manual')
}

export function acceptCandidate(id: number, editedMessage?: string): void {
  const cand = pendingCandidates.value.find(c => c.id === id)
  if (!cand) return
  const message = (editedMessage ?? cand.decision.message).trim()
  if (!message) {
    appendLog('⚠️ [AI 融入] 发送内容为空')
    return
  }
  pendingCandidates.value = pendingCandidates.value.filter(c => c.id !== id)
  const isCurrent = sessionGuard()
  void (async () => {
    const ok = await sendAiChatDanmaku(message, isCurrent)
    if (!isCurrent()) return
    // Later rounds stay consistent with what the room saw: the possibly edited text, not the proposal.
    const entry = conversationHistory.find(e => e.candidateId === id)
    if (entry) {
      entry.chat = message
      entry.unsent = !ok
    }
    const { transcript, frames, decision } = cand
    appendHistory({ transcript, message, reason: decision.reason, sent: ok, frames, scene: decision.scene })
  })()
}

export function skipCandidate(id: number): void {
  const cand = pendingCandidates.value.find(c => c.id === id)
  if (!cand) return
  pendingCandidates.value = pendingCandidates.value.filter(c => c.id !== id)
  const { transcript, frames, decision } = cand
  const entry = conversationHistory.find(e => e.candidateId === id)
  if (entry) entry.chat = `[未采用:${decision.message}]`
  const reason = decision.reason ? `（用户跳过）${decision.reason}` : '（用户跳过）'
  appendHistory({ transcript, message: '', reason, sent: false, frames, scene: decision.scene })
}

export function clearAiChatHistory(): void {
  aiChatHistory.value = []
}

/** Reference-counted start; the first call wires the subscriptions and effects. Pair 1:1 with `stopAiChatEngine`. */
export function startAiChatEngine(): void {
  startCount++
  if (startCount > 1) return

  // Deliberately keep `aiChatHistory` across off/on toggles; pending candidates' transcripts may no longer be relevant.
  viewerBuffer.length = 0
  conversationHistory.length = 0
  viewerReceivedSinceLastGen = 0
  pendingCandidates.value = []
  aiChatViewerCount.value = 0
  // Reset so a restart recovers an engine left wedged by a stalled in-flight call.
  inflight = false
  // Clear stale STT state so we don't fire on content accumulated while off.
  sttTranscriptBuffer.value = ''
  sttEndpointReached.value = false
  sttUtteranceStartedAt.value = null
  lastSceneCutAt = null
  lastCooldownSpeechAt = null
  aiChatSttCooldownUntil.value = 0
  cpmTracker.clear()
  // The history that saw the last upload is gone, so a new session starts with a fresh picture.
  lastUpload = null

  teardown.push(
    // A vision note belongs to the model that produced it; the next round re-checks the new one.
    effect(() => {
      void activeLlmProvider.value
      aiChatVisionNote.value = ''
    }),
    // Disabling cooldown mid-pause lifts it immediately rather than making the user wait it out.
    effect(() => {
      if (!aiChatSttCooldownAuto.value && aiChatSttCooldownSec.value <= 0) {
        aiChatSttCooldownUntil.value = 0
      }
    }),
    onSceneCut(handleSceneCut),
    subscribeDanmaku({
      onMessage: ev => {
        const text = ev.text.trim()
        // Drop our own echoes and Copy Ninja group copies before tracking room velocity.
        if (
          (!text && !ev.emoticonUnique) ||
          (text && isLikelySelfEcho(text)) ||
          (ev.uid && isCopyNinjaMember(ev.uid))
        ) {
          return
        }
        cpmTracker.record(Date.now())
        // Emotes count toward room velocity but carry only display names, not textual context.
        if (!text || ev.isEmote) return
        viewerBuffer.push({ uname: ev.uname, text })
        const window = viewerWindow()
        while (viewerBuffer.length > window) viewerBuffer.shift()
        aiChatViewerCount.value++
        viewerReceivedSinceLastGen++
        // Viewer-only trigger; only when nothing else is queued, else it double-fires.
        const interval = Math.max(1, aiChatViewerInterval.value)
        if (viewerReceivedSinceLastGen >= interval && !scheduledTimer && !inflight) {
          scheduleGeneration(DEBOUNCE_AFTER_GEN_VIEWER_MS, 'viewer')
        }
      },
    }),
    effect(() => {
      // Track both signals so an endpoint marker can pull a scheduled gen forward.
      const buffer = sttTranscriptBuffer.value
      const endpoint = sttEndpointReached.value
      if ((!buffer.trim() && !endpoint) || inflight) return
      const now = Date.now()
      if (isSttCoolingDown(now)) {
        archiveCooldownSpeech(now)
        return
      }
      const ready = endpoint || SENTENCE_END_REGEX.test(buffer.trim()) || buffer.length > READY_BUFFER_LEN
      scheduleGeneration(ready ? DEBOUNCE_READY_MS : DEBOUNCE_FALLBACK_MS, 'transcript')
    })
  )
  aiChatStatus.value = 'idle'
}

/** Decrement the ref count; at zero, tear down subscriptions, effects and timer. A stray call past zero is a no-op. */
export function stopAiChatEngine(): void {
  if (startCount === 0) return
  startCount--
  if (startCount > 0) return
  session++
  // Like start: a stopped engine must not leave candidates that can still be sent.
  pendingCandidates.value = []
  for (const dispose of teardown.splice(0)) dispose()
  clearScheduled()
  aiChatSttCooldownUntil.value = 0
  lastCooldownSpeechAt = null
  cpmTracker.clear()
  aiChatStatus.value = 'disabled'
}
