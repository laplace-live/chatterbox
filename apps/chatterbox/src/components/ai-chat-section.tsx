import { useSignal } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'

import {
  type AiChatEngineStatus,
  type AiChatFrameThumb,
  type AiChatHistoryEntry,
  acceptCandidate,
  aiChatHistory,
  aiChatLastGenAt,
  aiChatLastPromptTokens,
  aiChatModelRejectsImages,
  aiChatStatus,
  aiChatSttCooldownUntil,
  aiChatViewerCount,
  aiChatVisionNote,
  clearAiChatHistory,
  getAiChatSttCooldownSec,
  pendingCandidates,
  skipCandidate,
  TEXT_ONLY_MODEL_NOTE,
  triggerNow,
} from '../lib/ai-chat'
import { describeLlmGap } from '../lib/llm-tasks'
import {
  aiChatAutoSend,
  aiChatContextMaxChars,
  aiChatEnabled,
  aiChatMaxMessageLength,
  aiChatPanelOpen,
  aiChatSttCooldownAuto,
  aiChatSttCooldownSec,
  aiChatTemperature,
  aiChatViewerInterval,
  aiChatViewerWindow,
  llmActivePromptAiChat,
  llmPromptsAiChat,
  sttRunning,
  visionEnabled,
  visionMode,
} from '../lib/store'
import { describeAvailability, describeCaptionerStatus } from '../lib/vision/availability'
import { captionerStatus } from '../lib/vision/captioner'
import { visionAvailability } from '../lib/vision/frame-sampler'
import { PromptPicker } from './prompt-picker'
import { AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { ScrollArea } from './ui/scroll-area'

const ROW_CLASS = 'flex gap-2 items-center flex-wrap mb-2'

const STATUS_PILLS: Record<AiChatEngineStatus, { label: string; color: string }> = {
  generating: { label: '生成中…', color: '#36a185' },
  waiting: { label: '准备生成', color: '#c98a00' },
  idle: { label: '等待中', color: '#666' },
  disabled: { label: '未启用', color: '#888' },
}

/** Numeric 高级设置 inputs; out-of-range input is clamped and unparsable input resets to `fallback`. */
const ADVANCED_FIELDS = [
  {
    id: 'aiChatMaxMsgLen',
    label: '弹幕最长',
    setting: aiChatMaxMessageLength,
    min: 1,
    max: 200,
    fallback: 40,
    suffix: '字',
  },
  {
    id: 'aiChatViewerInterval',
    label: '每',
    setting: aiChatViewerInterval,
    min: 1,
    max: 1000,
    fallback: 10,
    suffix: '条弹幕触发',
  },
  {
    id: 'aiChatViewerWindow',
    label: '观众窗口',
    setting: aiChatViewerWindow,
    min: 1,
    max: 500,
    fallback: 50,
    suffix: '条',
  },
  {
    id: 'aiChatContextMax',
    label: '上下文上限',
    setting: aiChatContextMaxChars,
    min: 256,
    max: 32_768,
    step: 128,
    width: 'w-20',
    fallback: 2048,
    suffix: '字',
  },
  {
    id: 'aiChatTemperature',
    label: '采样温度',
    setting: aiChatTemperature,
    min: 0,
    max: 2,
    step: 0.1,
    fallback: 0.7,
    float: true,
  },
  {
    id: 'aiChatSttCooldownSec',
    label: '语音冷却',
    setting: aiChatSttCooldownSec,
    min: 0,
    max: 300,
    fallback: 0,
    suffix: '秒',
    disabledWhen: aiChatSttCooldownAuto,
  },
]

function relativeTime(ts: number | null, now: number): string {
  if (ts === null) return '尚未生成'
  const sec = Math.max(0, Math.floor((now - ts) / 1000))
  if (sec < 5) return '刚刚'
  if (sec < 60) return `${sec} 秒前`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  return `${Math.floor(min / 60)} 小时前`
}

function truncateForRow(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`
}

/** `画面：` readout; in direct mode a model that can't take images outranks frame availability. */
function visionFrameText(): string {
  if (visionMode.value === 'direct') {
    if (aiChatVisionNote.value) return aiChatVisionNote.value
    if (aiChatModelRejectsImages()) return TEXT_ONLY_MODEL_NOTE
  }
  return describeAvailability(visionAvailability.value)
}

/** One `·`-separated item of the status row. */
function Fact({ children }: { children: ComponentChildren }) {
  return (
    <>
      <span>·</span>
      <span>{children}</span>
    </>
  )
}

/** Thumbnails of the frames an AI 融入 call carried. */
function FrameThumbs({ frames }: { frames: AiChatFrameThumb[] }) {
  if (frames.length === 0) return null
  return (
    <div class='mt-0.5 flex flex-wrap gap-1'>
      {frames.map((frame, i) => (
        <img
          key={i}
          src={frame.thumbUrl}
          alt={`直播画面（${frame.label}）`}
          title={frame.label}
          class='block h-9 rounded-sm'
        />
      ))}
    </div>
  )
}

function HistoryRow({ entry }: { entry: AiChatHistoryEntry }) {
  // Empty message = skip (⏭); non-empty + !sent = enqueue failed (❌).
  const [icon, color] = !entry.message ? ['⏭', '#888'] : entry.sent ? ['✅', '#36a185'] : ['❌', '#f44']
  return (
    <div class='border-b-solid border-b border-b-ga2 py-0.5'>
      <div class='flex flex-wrap items-baseline gap-1'>
        <span style={{ color }}>{icon}</span>
        {entry.message ? (
          <span class='flex-1 break-all'>{entry.message}</span>
        ) : (
          <span class='flex-1 break-all text-ga6'>{entry.reason || '（无理由）'}</span>
        )}
      </div>
      {entry.transcript && <div class='break-all text-ga6'>主播: {truncateForRow(entry.transcript, 80)}</div>}
      {entry.scene && <div class='break-all text-ga6'>画面: {entry.scene}</div>}
      <FrameThumbs frames={entry.frames} />
    </div>
  )
}

export function AiChatSection() {
  // Tick a local "now" so relative-time labels refresh without a global signal write.
  const now = useSignal(Date.now())
  useEffect(() => {
    const id = setInterval(() => {
      now.value = Date.now()
    }, 1000)
    return () => clearInterval(id)
  }, [])

  // The candidate being edited inline; one row at a time.
  const editing = useSignal<{ id: number; text: string } | null>(null)

  const gap = describeLlmGap('aiChat')
  const llmReady = gap === null
  const enabled = aiChatEnabled.value
  const autoSend = aiChatAutoSend.value
  const candidates = pendingCandidates.value
  const history = aiChatHistory.value
  const lastEntry = history[history.length - 1]
  const pill = STATUS_PILLS[aiChatStatus.value]
  const sttCooldownRemaining = Math.max(0, Math.ceil((aiChatSttCooldownUntil.value - now.value) / 1000))

  const handleConfirmEdit = () => {
    const edited = editing.value
    editing.value = null
    if (edited) acceptCandidate(edited.id, edited.text)
  }

  const handleCancelEdit = () => {
    editing.value = null
  }

  return (
    <AccordionItem
      open={aiChatPanelOpen.value}
      onOpenChange={v => {
        aiChatPanelOpen.value = v
      }}
      data-section='ai-chat'
    >
      <AccordionTrigger>AI 融入{enabled ? ' 🟡' : ''}</AccordionTrigger>
      <AccordionContent>
        <div class={`${ROW_CLASS} mt-2`}>
          <Checkbox id='aiChatEnabled' bind={aiChatEnabled} label='启用 AI 融入' />
          <Checkbox id='aiChatVision' bind={visionEnabled} label='看画面' />
          {/* Auto / Review toggle; filled when active. */}
          <Button
            variant={autoSend ? 'default' : 'outline'}
            size='sm'
            disabled={!enabled || !llmReady}
            onClick={() => {
              aiChatAutoSend.value = !aiChatAutoSend.value
            }}
            title={autoSend ? '当前：自动发送（点击切换到候选审核）' : '当前：候选审核（点击切换到自动发送）'}
          >
            {autoSend ? '自动发送' : '候选审核'}
          </Button>
          <Button
            variant='outline'
            size='sm'
            disabled={!enabled || !llmReady}
            onClick={() => triggerNow()}
            title='立即触发一次 LLM 生成（无论缓冲区状态如何）'
          >
            立即生成
          </Button>
        </div>

        {!llmReady && enabled && <div class='mb-2 text-[#f44]'>{gap}</div>}

        <div class={`${ROW_CLASS} text-ga6`}>
          <span style={{ color: pill.color }}>{pill.label}</span>
          <Fact>转录：{sttRunning.value ? '已启动' : '未启动（可选）'}</Fact>
          <Fact>本次观众消息：{aiChatViewerCount.value}</Fact>
          <Fact>上次生成：{relativeTime(aiChatLastGenAt.value, now.value)}</Fact>
          {sttCooldownRemaining > 0 ? (
            <Fact>
              <span class='text-brand'>语音冷却中 {sttCooldownRemaining} 秒</span>
            </Fact>
          ) : (
            sttRunning.value &&
            aiChatSttCooldownAuto.value && <Fact>语音冷却 {getAiChatSttCooldownSec(now.value)} 秒</Fact>
          )}
          {visionEnabled.value && <Fact>画面：{visionFrameText()}</Fact>}
          {visionEnabled.value && visionMode.value === 'caption' && (
            <Fact>描述：{describeCaptionerStatus(captionerStatus.value)}</Fact>
          )}
          {aiChatLastPromptTokens.value !== null && <Fact>输入 {aiChatLastPromptTokens.value} tokens</Fact>}
        </div>

        {/* Latest outcome inline — skips otherwise only live in the collapsed 最近决策 list. */}
        {lastEntry && (
          <div class='mb-2 break-all text-ga6'>
            上次决策：
            {lastEntry.message
              ? `${lastEntry.sent ? '✅' : '❌'} ${lastEntry.message}`
              : `⏭ ${truncateForRow(lastEntry.reason, 60)}`}
          </div>
        )}

        {/* Pending candidates (Review mode only). */}
        {!autoSend && (
          <div class='mb-2'>
            <div class='mb-1 font-bold'>
              候选弹幕
              {candidates.length > 0 && <span class='font-normal text-ga6'> ({candidates.length})</span>}
            </div>
            {candidates.length === 0 ? (
              <div class='text-ga4'>暂无候选 — 等待观众消息或转录文本触发生成</div>
            ) : (
              <ScrollArea className='max-h-90'>
                {/* Engine appends to the end; reverse for newest-first display. */}
                {[...candidates].reverse().map(cand => (
                  <div key={cand.id} class='border-b-solid border-b border-b-ga2 py-1'>
                    {editing.value?.id === cand.id ? (
                      <div class='flex flex-wrap items-center gap-1'>
                        <Input
                          className='min-w-40 flex-1'
                          value={editing.value.text}
                          onInput={e => {
                            editing.value = { id: cand.id, text: e.currentTarget.value }
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && !e.isComposing) {
                              e.preventDefault()
                              handleConfirmEdit()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              handleCancelEdit()
                            }
                          }}
                        />
                        <Button variant='default' size='sm' onClick={handleConfirmEdit}>
                          发送
                        </Button>
                        <Button variant='outline' size='sm' onClick={handleCancelEdit}>
                          取消
                        </Button>
                      </div>
                    ) : (
                      <div>
                        <div class='flex flex-wrap items-baseline gap-1'>
                          <span class='flex-1 break-all'>{cand.decision.message}</span>
                          <Button variant='default' size='sm' onClick={() => acceptCandidate(cand.id)}>
                            发送
                          </Button>
                          <Button
                            variant='outline'
                            size='sm'
                            onClick={() => {
                              editing.value = { id: cand.id, text: cand.decision.message }
                            }}
                          >
                            编辑
                          </Button>
                          <Button variant='ghost' size='sm' onClick={() => skipCandidate(cand.id)}>
                            跳过
                          </Button>
                        </div>
                        {cand.stale && (
                          <div class='text-[#c98a00]' title='生成期间画面变化较大，这条弹幕可能已经过时'>
                            ⚠ 画面已变化
                          </div>
                        )}
                        {cand.transcript && (
                          <div class='break-all text-ga6'>主播: {truncateForRow(cand.transcript, 80)}</div>
                        )}
                        {cand.decision.reason && <div class='break-all text-ga6'>理由: {cand.decision.reason}</div>}
                        {cand.decision.scene && <div class='break-all text-ga6'>画面: {cand.decision.scene}</div>}
                        <FrameThumbs frames={cand.frames} />
                      </div>
                    )}
                  </div>
                ))}
              </ScrollArea>
            )}
          </div>
        )}

        {/* Decision feed; folded into an Accordion to cap panel height. */}
        <AccordionItem className='mb-2'>
          <AccordionTrigger>
            最近决策
            {history.length > 0 && <span class='font-normal text-ga6'> ({history.length})</span>}
          </AccordionTrigger>
          <AccordionContent>
            <ScrollArea className='max-h-40'>
              {history.length === 0 ? (
                <div class='text-ga4'>暂无决策记录</div>
              ) : (
                [...history].reverse().map(entry => <HistoryRow key={entry.id} entry={entry} />)
              )}
            </ScrollArea>
            {history.length > 0 && (
              <div class='mt-1'>
                <Button variant='outline' size='sm' onClick={() => clearAiChatHistory()}>
                  清空记录
                </Button>
              </div>
            )}
          </AccordionContent>
        </AccordionItem>

        {/* Prompt picker shown unconditionally: setting an active prompt is what makes the LLM usable. */}
        <div class={ROW_CLASS}>
          <Label htmlFor='aiChatPrompt'>提示词：</Label>
          <PromptPicker
            id='aiChatPrompt'
            className='min-w-30 flex-1 truncate'
            prompts={llmPromptsAiChat.value}
            activeIndex={llmActivePromptAiChat.value}
            onActiveIndexChange={v => {
              llmActivePromptAiChat.value = v
            }}
            emptyText='暂无提示词，请前往「设置 → LLM 提示词 → AI 融入」添加'
            previewGraphemes={20}
          />
        </div>

        <AccordionItem>
          <AccordionTrigger>AI 融入高级设置</AccordionTrigger>
          <AccordionContent>
            <div class='mt-1 grid grid-cols-2 gap-2'>
              {ADVANCED_FIELDS.map(field => (
                <div key={field.id} class='flex items-center gap-1'>
                  <Label htmlFor={field.id}>{field.label}</Label>
                  <Input
                    id={field.id}
                    type='number'
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    className={field.width ?? 'w-15'}
                    value={field.setting.value}
                    disabled={field.disabledWhen?.value}
                    onInput={e => {
                      const { value } = e.currentTarget
                      const v = field.float ? parseFloat(value) : parseInt(value, 10)
                      field.setting.value = Number.isFinite(v)
                        ? Math.max(field.min, Math.min(field.max, v))
                        : field.fallback
                    }}
                  />
                  {field.suffix && <span>{field.suffix}</span>}
                </div>
              ))}
            </div>
            <div class='my-2'>
              <Checkbox id='aiChatSttCooldownAuto' bind={aiChatSttCooldownAuto} label='自动冷却（按弹幕速率）' />
            </div>
            <div class='text-ga6'>
              观众触发：累积一定数量的新观众弹幕后自动调用 LLM。观众窗口：每次提示词中携带的最近 N
              条观众消息。上下文上限：发送到 LLM 的上下文（历史 +
              观众）字符总数预算。语音冷却：回应主播语音后（自动发送在发送成功后、候选审核在生成候选后）暂停回应的秒数，0
              为关闭，自动冷却按房间弹幕速率在 10–60
              秒间调节；期间主播说的话留到冷却结束再回应，有话待回应时观众触发也会等待。未启动转录时仅由观众弹幕、「立即生成」与画面变化（需在「设置
              → 画面识别」中开启）触发。
            </div>
          </AccordionContent>
        </AccordionItem>
      </AccordionContent>
    </AccordionItem>
  )
}
