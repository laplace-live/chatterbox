import { type Signal, useSignal } from '@preact/signals'
import { IconChevronDown, IconChevronUp } from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

import type { LlmModel } from '../lib/llm'
import type { RemoteKeywords, ReplacementRule } from '../lib/store'

import { ensureRoomId, getCsrfToken, sendDanmaku } from '../lib/api'
import { BUFFER_LOW_WINDOW_MS, IDLE_SLOW_RATE, isIdleRate, MIN_STABLE_THRESHOLD } from '../lib/auto-seek-rate'
import {
  BASE_URL,
  DEFAULT_DANMAKU_USERNAME_FORMAT,
  DEFAULT_INVISIBLE_CHAR,
  INVISIBLE_CHAR_CUSTOM,
  INVISIBLE_CHAR_PRESETS,
} from '../lib/const'
import { forceCstTime, formatDateTime } from '../lib/display-time'
import { fetchLlmModels, formatLlmPricing } from '../lib/llm'
import { describeLlmBackupGap, LLM_FALLBACK_TIMEOUT_MS } from '../lib/llm-tasks'
import { appendLog, maxLogLines } from '../lib/log'
import { isRegexEntry, validateRegexEntry } from '../lib/message-blacklist'
import { applySettingsFile, exportSettings, parseSettingsFile } from '../lib/settings-io'
import {
  activeLlmProvider,
  activeTab,
  addLlmProvider,
  autoBlendMessageBlacklist,
  autoBlendUserBlacklist,
  autoQualityEnabled,
  autoSeekAvoidPops,
  autoSeekBufferThreshold,
  autoSeekCurrentBufferLen,
  autoSeekCurrentBufferLow,
  autoSeekCurrentRate,
  autoSeekEnabled,
  autoSeekWhenHidden,
  cachedRoomId,
  danmakuDirectAlwaysShow,
  danmakuDirectConfirm,
  danmakuDirectMode,
  danmakuUsernameEnabled,
  danmakuUsernameFormat,
  dialogOpen,
  floatingInputEnabled,
  forceScrollDanmaku,
  hideUidWatermark,
  infoFertilityEnabled,
  infoGuildEnabled,
  infoMcnEnabled,
  invisibleChar,
  invisibleCharCustom,
  invisibleCharPreset,
  laplaceChatRelayEnabled,
  liveEventRecordingEnabled,
  llmActivePromptAiChat,
  llmActivePromptAutoBlend,
  llmActivePromptAutoSend,
  llmActivePromptGlobal,
  llmActivePromptKanchi,
  llmActivePromptNormalSend,
  llmActiveProviderId,
  llmFallbackModels,
  llmPromptsAiChat,
  llmPromptsAutoBlend,
  llmPromptsAutoSend,
  llmPromptsGlobal,
  llmPromptsKanchi,
  llmPromptsNormalSend,
  llmProviders,
  localGlobalRules,
  localRoomRules,
  optimizeLayout,
  remoteKeywords,
  remoteKeywordsLastSync,
  remoteRulesEnabled,
  removeLlmProvider,
  selfDanmakuBorder,
  settingsAutoSeekOpen,
  settingsBlacklistOpen,
  settingsDebugOpen,
  settingsFeaturesOpen,
  settingsImportExportOpen,
  settingsLlmOpen,
  settingsLogOpen,
  settingsRulesOpen,
  settingsUserNotesOpen,
  updateLlmProvider,
} from '../lib/store'
import { applyUserNotesFile, exportUserNotes, parseUserNotesFile, userNotes } from '../lib/user-notes'
import { errorMessage, formatCodePoints, parseCustomChar } from '../lib/utils'
import { DecisionModelSettings } from './decision-model-settings'
import { LiveMessageDebug } from './live-message-debug'
import { PromptManager } from './prompt-manager'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Combobox } from './ui/combobox'
import { Input, type InputProps } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect } from './ui/native-select'
import { ScrollArea } from './ui/scroll-area'
import { Separator } from './ui/separator'
import { VisionSettings } from './vision-settings'

const SYNC_INTERVAL = 10 * 60 * 1000

// Dividers between siblings are <Separator /> elements, not trailing borders.
const SUB_SECTION_CLASS = 'my-2 first:mt-0 last:pb-0'
const HEADING_CLASS = 'font-bold mb-2'
const ROW_CLASS = 'flex gap-2 items-center flex-wrap mb-2'
const HINT_CLASS = 'my-2 text-ga6'
const EMPTY_CLASS = 'text-ga4'
const LINK_CLASS = 'text-link no-underline'
const LIST_ROW_TEXT = 'flex-1 break-all font-mono'
const ADD_ROW_CLASS = 'flex gap-1 items-center flex-wrap'
const FILL_INPUT_CLASS = 'flex-1 min-w-[80px]'
const DELETE_BTN_CLASS = 'text-[red]'

const MODALITY_TAGS = [
  { modality: 'image', label: '图片' },
  { modality: 'video', label: '视频' },
] as const

interface PromptSpec {
  /** Picker id, also the label's `htmlFor`. */
  id: string
  title: string
  hint: string
  prompts: Signal<string[]>
  active: Signal<number>
  placeholder: string
}

const GLOBAL_PROMPT: PromptSpec = {
  id: 'llmPromptGlobal',
  title: '全局提示词',
  hint: '会拼接到下方每个功能提示词的前面。常用于设置统一的角色、语气、安全规则等。留空则只发送对应功能的提示词',
  prompts: llmPromptsGlobal,
  active: llmActivePromptGlobal,
  placeholder: '例如：你是一个哔哩哔哩弹幕助手，回复需保持简短、自然、避免敏感词，并不要使用表情符号…',
}

const FEATURE_PROMPTS: PromptSpec[] = [
  {
    id: 'llmPromptNormalSend',
    title: '常规发送',
    hint: '用于常规发送 / +1 / 偷弹幕等手动发送动作的 LLM 改写',
    prompts: llmPromptsNormalSend,
    active: llmActivePromptNormalSend,
    placeholder: '例如：用最少的改动，略微修改原文内容，保证原文意思不变',
  },
  {
    id: 'llmPromptAutoBlend',
    title: '自动融入',
    hint: '用于「自动融入」检测到趋势后调用 LLM 生成跟随弹幕的提示词',
    prompts: llmPromptsAutoBlend,
    active: llmActivePromptAutoBlend,
    placeholder: '例如：你是一个龟龟暖男，把所有输入内容改写成暖男弹幕',
  },
  {
    id: 'llmPromptAutoSend',
    title: '独轮车',
    hint: '用于独轮车自动发送时，让 LLM 在每轮发送前对模板进行改写',
    prompts: llmPromptsAutoSend,
    active: llmActivePromptAutoSend,
    placeholder: '例如：你是一个猫娘，所有弹幕最后都要加「喵～」',
  },
  {
    id: 'llmPromptAiChat',
    title: 'AI 融入',
    hint: '用于「发送 → AI 融入」根据观众弹幕的上下文（及可选的语音转录）生成模拟观众弹幕的角色设定与生成规则',
    prompts: llmPromptsAiChat,
    active: llmActivePromptAiChat,
    placeholder: '例如：你是一位幽默的成年观众，喜欢用简短中文吐槽…',
  },
  {
    id: 'llmPromptKanchi',
    title: '感知忍術',
    hint: '用于「忍者 → 感知忍術」：分身跟随前用 LLM 改写主控发出的弹幕，不再照抄原文（表情不改写）',
    prompts: llmPromptsKanchi,
    active: llmActivePromptKanchi,
    placeholder: '例如：用自己的话换个说法表达同样的意思，不要照抄原文',
  },
]

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

/** Cloud keywords for room `rid`, if it has any. */
function remoteRoomKeywords(rk: RemoteKeywords | null, rid: number | null): Record<string, string> | undefined {
  return rid === null ? undefined : rk?.rooms?.find(r => String(r.room) === String(rid))?.keywords
}

/** 云端规则 status line; derived on render so 最后同步 follows the time zone setting. */
function remoteRulesStatus(syncing: boolean, syncError: string | null): { text: string; color: string } {
  if (!remoteRulesEnabled.value) return { text: '已禁用', color: '#666' }
  if (syncing) return { text: '正在同步…', color: '#666' }
  if (syncError !== null) return { text: `同步失败: ${syncError}`, color: '#f44' }
  const rk = remoteKeywords.value
  const ls = remoteKeywordsLastSync.value
  if (!rk || !ls) return { text: '未同步', color: '#666' }
  const globalCount = Object.keys(rk.global?.keywords ?? {}).length
  const roomCount = Object.keys(remoteRoomKeywords(rk, cachedRoomId.value) ?? {}).length
  const timeStr = formatDateTime(ls, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  return {
    text: `最后同步: ${timeStr}，当前房间共 ${globalCount + roomCount} 条规则（全局 ${globalCount} + 当前房间 ${roomCount}）`,
    color: '#36a185',
  }
}

/** Whether the cached 云端规则 are missing or older than `SYNC_INTERVAL`. */
function remoteRulesStale(): boolean {
  const ls = remoteKeywordsLastSync.value
  return !ls || Date.now() - ls > SYNC_INTERVAL
}

interface KeywordPair {
  from: string
  to: string
}

interface KeywordGroup {
  pairs: KeywordPair[]
  /** Log line opening the group, before ` (n 个)`. */
  title: string
  /** Log line closing the group, before `：blocked/n 个原词被屏蔽`. */
  summary: string
}

interface KeywordTest {
  /** Idle text of the button starting the test. */
  label: string
  confirmText: string
  emptyText: string
  /** `云端` or `本地`, as named in the start and end log lines. */
  scope: string
  /** The room group's name in the start log line. */
  roomLabel: string
  /** Global group, then room group; read once the room id has resolved. */
  groups: (rid: number | null) => [KeywordGroup, KeywordGroup]
}

const keywordPairs = (keywords: Record<string, string> | undefined): KeywordPair[] =>
  Object.entries(keywords ?? {})
    .filter(([from]) => from)
    .map(([from, to]) => ({ from, to }))

const rulePairs = (rules: ReplacementRule[]): KeywordPair[] =>
  rules.filter(r => r.from).map(r => ({ from: r.from ?? '', to: r.to ?? '' }))

const REMOTE_KEYWORD_TEST: KeywordTest = {
  label: '测试云端词库',
  confirmText:
    '即将测试当前直播间的云端替换词，请避免在当前直播间正在直播时进行测试，否则可能会给主播造成困扰，是否继续？',
  emptyText: '⚠️ 没有云端替换词可供测试，请先同步云端规则',
  scope: '云端',
  roomLabel: '房间',
  groups: rid => {
    const rk = remoteKeywords.value
    return [
      { pairs: keywordPairs(rk?.global?.keywords), title: '📡 测试云端全局替换词', summary: '📡 全局替换词测试完成' },
      {
        pairs: keywordPairs(remoteRoomKeywords(rk, rid)),
        title: '🏠 测试云端房间专属替换词',
        summary: '🏠 房间专属替换词测试完成',
      },
    ]
  },
}

const LOCAL_KEYWORD_TEST: KeywordTest = {
  label: '测试本地词库',
  confirmText: '即将测试本地替换词，请避免在当前直播间正在直播时进行测试，否则可能会给主播造成困扰，是否继续？',
  emptyText: '⚠️ 没有本地替换词可供测试，请先添加本地替换规则',
  scope: '本地',
  roomLabel: '当前房间',
  groups: rid => [
    { pairs: rulePairs(localGlobalRules.value), title: '📋 测试本地全局替换词', summary: '📋 本地全局替换词测试完成' },
    {
      pairs: rid !== null ? rulePairs(localRoomRules.value[String(rid)] ?? []) : [],
      title: '🏠 测试本地房间替换词',
      summary: '🏠 本地房间替换词测试完成',
    },
  ],
}

/** Sends `from`, then `to` 2 s later if B站 blocked `from`; logs the outcome and returns 1 when `from` was blocked. */
async function testKeywordPair({ from, to }: KeywordPair, roomId: number, csrfToken: string): Promise<number> {
  const original = await sendDanmaku(from, roomId, csrfToken)
  if (original.success) {
    appendLog('  ⚠️ 原词未被屏蔽，请考虑提交贡献词条')
    return 0
  }
  await sleep(2000)
  const replaced = await sendDanmaku(to, roomId, csrfToken)
  appendLog(`  ✅ 原词被屏蔽 (错误: ${original.error})，测试替换词: ${to}`)
  appendLog(replaced.success ? '  ✅ 替换词未被屏蔽' : `  ❌ 替换词也被屏蔽 (错误: ${replaced.error})`)
  return 1
}

/** Live-tests every keyword pair in this room, 2 s apart, logging progress and blocked counts. */
async function testKeywords(test: KeywordTest, testing: Signal<boolean>): Promise<void> {
  if (!confirm(test.confirmText)) return
  testing.value = true
  try {
    const roomId = await ensureRoomId()
    const csrfToken = getCsrfToken()
    if (!csrfToken) {
      appendLog('❌ 未找到登录信息，请先登录 Bilibili')
      return
    }
    const [globalGroup, roomGroup] = test.groups(cachedRoomId.value)
    const total = globalGroup.pairs.length + roomGroup.pairs.length
    if (total === 0) {
      appendLog(test.emptyText)
      return
    }
    appendLog(
      `🔵 开始测试${test.scope}替换词 ${total} 个（全局 ${globalGroup.pairs.length} + ${test.roomLabel} ${roomGroup.pairs.length}）`
    )
    let tested = 0
    let totalBlocked = 0
    for (const { pairs, title, summary } of [globalGroup, roomGroup]) {
      if (pairs.length === 0) continue
      appendLog(`\n${title} (${pairs.length} 个)`)
      let blocked = 0
      for (const pair of pairs) {
        tested++
        appendLog(`[${tested}/${total}] 测试: ${pair.from}`)
        blocked += await testKeywordPair(pair, roomId, csrfToken)
        if (tested < total) await sleep(2000)
      }
      totalBlocked += blocked
      appendLog(`${summary}：${blocked}/${pairs.length} 个原词被屏蔽`)
    }
    appendLog(`\n🔵 ${test.scope}测试完成！共测试 ${total} 个词，其中 ${totalBlocked} 个原词被屏蔽`)
  } catch (err) {
    appendLog(`🔴 测试出错：${errorMessage(err)}`)
  } finally {
    testing.value = false
  }
}

/** `onKeyDown` handler running `fn` on Enter, unless an IME is composing. */
function onEnterKey(fn: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      fn()
    }
  }
}

// Plain functions, not components: their signal reads must re-render SettingsTab itself (re-syncing its other inputs), as inline JSX did.

/** Accordion section whose open state persists in `open`. */
function section(open: Signal<boolean>, title: string, content: ComponentChildren) {
  return (
    <AccordionItem
      open={open.value}
      onOpenChange={v => {
        open.value = v
      }}
      className='mb-1'
    >
      <AccordionTrigger>{title}</AccordionTrigger>
      <AccordionContent className='pt-2 pb-2'>{content}</AccordionContent>
    </AccordionItem>
  )
}

/** Button starting `test`, disabled while `testing`. */
function testButton(test: KeywordTest, testing: Signal<boolean>) {
  return (
    <Button variant='outline' size='sm' disabled={testing.value} onClick={() => void testKeywords(test, testing)}>
      {testing.value ? '测试中…' : test.label}
    </Button>
  )
}

/** Checkbox bound to `signal`. */
function signalCheckbox(id: string, signal: Signal<boolean>, label: string, disabled?: boolean) {
  return (
    <Checkbox
      id={id}
      checked={signal.value}
      disabled={disabled}
      onInput={e => {
        signal.value = e.currentTarget.checked
      }}
      label={label}
    />
  )
}

/** Fill-width text input bound to `draft`; Enter runs `onEnter`. */
function draftInput(
  draft: Signal<string>,
  placeholder: string,
  onEnter: () => void,
  inputMode?: InputProps['inputMode']
) {
  return (
    <Input
      placeholder={placeholder}
      inputMode={inputMode}
      className={FILL_INPUT_CLASS}
      value={draft.value}
      onInput={e => {
        draft.value = e.currentTarget.value
      }}
      onKeyDown={onEnterKey(onEnter)}
    />
  )
}

/** Labeled `PromptManager` for one prompt list. */
function promptField({ id, title, hint, prompts, active, placeholder }: PromptSpec, className?: string) {
  return (
    <div key={id} class={className}>
      <Label htmlFor={id} className='mb-1 block font-bold'>
        {title}
      </Label>
      <div class='mb-1 text-ga6'>{hint}</div>
      <PromptManager
        selectId={id}
        prompts={prompts.value}
        activeIndex={active.value}
        onPromptsChange={v => {
          prompts.value = v
        }}
        onActiveIndexChange={v => {
          active.value = v
        }}
        placeholder={placeholder}
      />
    </div>
  )
}

/** Rule list plus a 替换前 → 替换后 add row; drafts live in the caller so they survive room switches. */
function ruleEditor(o: {
  rules: ReplacementRule[]
  emptyText: string
  from: Signal<string>
  to: Signal<string>
  /** Stores `edit` applied to the current rules. */
  update: (edit: (rules: ReplacementRule[]) => ReplacementRule[]) => void
}) {
  const add = () => {
    if (!o.from.value) {
      appendLog('⚠️ 替换前的内容不能为空')
      return
    }
    const rule = { from: o.from.value, to: o.to.value }
    o.update(rules => [...rules, rule])
    o.from.value = ''
    o.to.value = ''
  }
  return (
    <>
      <ScrollList
        className='mb-2 max-h-40'
        emptyText={o.emptyText}
        items={o.rules}
        renderRow={(rule, i) => (
          <ListRow key={i} action='删除' onAction={() => o.update(rules => rules.filter((_, j) => j !== i))}>
            <span class={LIST_ROW_TEXT}>
              {rule.from ?? '(空)'} → {rule.to ?? '(空)'}
            </span>
          </ListRow>
        )}
      />
      <div class={ADD_ROW_CLASS}>
        {draftInput(o.from, '替换前', add)}
        <span>→</span>
        {draftInput(o.to, '替换后', add)}
        <Button variant='outline' size='sm' onClick={add}>
          添加
        </Button>
      </div>
    </>
  )
}

/** Heading with a muted ` (n)` count when non-empty. */
function CountHeading({ title, count }: { title: string; count: number }) {
  return (
    <div class={HEADING_CLASS}>
      {title}
      {count > 0 && <span class='font-normal text-ga6'> ({count})</span>}
    </div>
  )
}

/** Scrollable list of `items`, or `emptyText` when there are none. */
function ScrollList<T>({
  className,
  emptyText,
  items,
  renderRow,
}: {
  className: string
  emptyText: string
  items: T[]
  renderRow: (item: T, index: number) => ComponentChildren
}) {
  return (
    <ScrollArea className={className}>
      {items.length === 0 ? <div class={EMPTY_CLASS}>{emptyText}</div> : items.map(renderRow)}
    </ScrollArea>
  )
}

/** List row: `children`, then a red ghost `action` button. */
function ListRow({
  action,
  onAction,
  children,
}: {
  action: string
  onAction: () => void
  children: ComponentChildren
}) {
  return (
    <div class='flex items-center gap-2 py-[.2em]'>
      {children}
      <Button variant='ghost' size='sm' className={DELETE_BTN_CLASS} onClick={onAction}>
        {action}
      </Button>
    </div>
  )
}

/** 导出 / 导入 buttons for one JSON backup; failures are logged as `导出…失败` / `导入…失败`, import ones also alerted. */
function BackupButtons({
  name,
  onExport,
  onImport,
}: {
  name: string
  onExport: () => void
  onImport: (text: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div class={ROW_CLASS}>
      <Button
        variant='outline'
        size='sm'
        onClick={() => {
          try {
            onExport()
          } catch (err) {
            appendLog(`❌ 导出${name}失败：${errorMessage(err)}`)
          }
        }}
      >
        {`导出${name}`}
      </Button>
      <Button variant='outline' size='sm' onClick={() => inputRef.current?.click()}>
        {`导入${name}`}
      </Button>
      {/* Reset .value after each pick so re-selecting the same file still fires onChange. */}
      <input
        ref={inputRef}
        type='file'
        accept='application/json,.json'
        class='hidden'
        onChange={async e => {
          const input = e.currentTarget
          const file = input.files?.[0]
          input.value = ''
          if (!file) return
          try {
            onImport(await file.text())
          } catch (err) {
            const msg = errorMessage(err)
            alert(`导入${name}失败：${msg}`)
            appendLog(`❌ 导入${name}失败：${msg}`)
          }
        }}
      />
    </div>
  )
}

/** Confirms with the parsed file's real count, then restores it and reloads. */
function importSettings(text: string) {
  const parsed = parseSettingsFile(text)
  const count = Object.keys(parsed.data).length
  const exportedAt = parsed.exportedAt ? formatDateTime(parsed.exportedAt) : '未知时间'
  const ok = confirm(
    `即将导入 ${count} 项设置（导出于 ${exportedAt}）。\n\n此操作将覆盖当前所有设置且无法撤销，导入完成后页面会自动刷新，是否继续？`
  )
  if (!ok) return
  applySettingsFile(parsed)
  // gmSignal caches initial values at module load; reload before any write-back clobbers the import.
  location.reload()
}

// Notes use their own JSON file so sharing doesn't leak other settings (LLM keys, etc.).
function exportNotes() {
  const count = exportUserNotes()
  appendLog(count === 0 ? '📝 暂无备注可导出（已生成空文件）' : `📝 已导出 ${count} 条用户备注`)
}

function importNotes(text: string) {
  const parsed = parseUserNotesFile(text)
  const count = Object.keys(parsed.notes).length
  const exportedAt = parsed.exportedAt ? formatDateTime(parsed.exportedAt) : '未知时间'
  const existing = Object.keys(userNotes.value).length
  // `confirm` has only two buttons, so stage it: first confirm import, then pick mode.
  const ok = confirm(
    `即将导入备注文件\n\n文件包含 ${count} 条备注（导出于 ${exportedAt}），本地现有 ${existing} 条。\n\n点击「确定」继续选择导入方式。`
  )
  if (!ok) return
  const merge =
    existing === 0 ||
    confirm(
      `请选择导入方式：\n\n确定 = 合并（同 UID 取较新版本，本地独有备注会保留）\n取消 = 覆盖（删除现有 ${existing} 条本地备注，仅保留文件中的备注）`
    )
  const result = applyUserNotesFile(parsed, merge ? 'merge' : 'replace')
  appendLog(
    merge
      ? `📝 合并完成：新增 ${result.added} 条，更新 ${result.updated} 条，跳过 ${result.skipped} 条（本地更新）`
      : `📝 覆盖完成：导入 ${result.added} 条，删除 ${result.removed} 条`
  )
}

/**
 * Live readout for the auto-seek section; reads the metric signals here so each tick re-renders only this.
 * Colour: red = below slowdown threshold, amber = above target, green = near target.
 */
function AutoSeekMetrics() {
  const bufferLen = autoSeekCurrentBufferLen.value
  const bufferLow = autoSeekCurrentBufferLow.value
  const rate = autoSeekCurrentRate.value
  const threshold = autoSeekBufferThreshold.value
  // The target holds the recent low over `BUFFER_LOW_WINDOW_MS`, not the instantaneous level.
  const delta = bufferLow - threshold
  const bufferColor = bufferLen < 0.2 ? '#f44' : delta > 1 ? '#e8a200' : '#36a185'
  const rateColor = isIdleRate(rate) ? '#666' : rate > 1 ? '#e8a200' : '#f44'
  return (
    <div class='rounded border border-solid border-ga2 bg-ga1 p-2'>
      <div class='flex flex-wrap gap-x-4 gap-y-1'>
        <div>
          当前延迟 <span style={{ color: bufferColor, fontWeight: 600 }}>{bufferLen.toFixed(2)} 秒</span>
          <span class='text-ga6'>
            {' '}
            (近 {BUFFER_LOW_WINDOW_MS / 1000} 秒最低 {bufferLow.toFixed(2)}，目标 {threshold.toFixed(2)}，差{' '}
            {delta >= 0 ? '+' : ''}
            {delta.toFixed(2)})
          </span>
        </div>
        <div>
          当前播放速度 <span style={{ color: rateColor, fontWeight: 600 }}>{rate.toFixed(2)}×</span>
        </div>
      </div>
    </div>
  )
}

/** Combobox option for a model; its price and modality tags are searchable, so typing 图片 lists the vision-capable ones. */
function modelOption(model: LlmModel, providerName?: string) {
  const priceStr = formatLlmPricing(model.pricing)
  const tags = MODALITY_TAGS.filter(t => model.inputModalities?.includes(t.modality)).map(t => t.label)
  return {
    value: model.id,
    // Use the id, not `model.name`: friendly names are longer and push pricing off-row.
    label: model.id,
    searchText: [model.id, model.name, priceStr, ...tags, providerName].filter(Boolean).join(' '),
    priceStr,
    tags,
    providerName,
  }
}

function ModelOptionRow({
  option: { label, priceStr, tags, providerName },
  selected,
}: {
  option: ReturnType<typeof modelOption>
  selected?: boolean
}) {
  return (
    <div class='flex flex-col gap-0.5'>
      <span class={cn('break-all', selected && 'font-bold')}>{label}</span>
      {(providerName || priceStr || tags.length > 0) && (
        <span class='flex flex-wrap items-center gap-1 text-ga6'>
          {providerName && <span class='break-all'>{providerName}</span>}
          {priceStr && <span>{priceStr}</span>}
          {tags.map(tag => (
            <span key={tag} class='rounded border border-solid border-ga3 px-1 text-[11px] leading-tight'>
              {tag}
            </span>
          ))}
        </span>
      )}
    </div>
  )
}

/** "LLM 设置" sub-section: multiple stored provider profiles, one active; fields edit the active profile. */
function LlmProviderSettings() {
  const keyVisible = useSignal(false)
  const fetching = useSignal(false)
  const fetchStatus = useSignal('')
  const fetchStatusColor = useSignal('#666')

  const provider = activeLlmProvider.value

  const refreshModels = async () => {
    const p = activeLlmProvider.value
    if (!p || fetching.value) return
    // The request may wait on a @connect prompt while the base or key is edited; its outcome is stale then.
    const settingsChanged = () => {
      const current = llmProviders.value.find(x => x.id === p.id)
      return !current || current.apiBase !== p.apiBase || current.apiKey !== p.apiKey
    }
    fetching.value = true
    fetchStatus.value = '正在获取模型列表…'
    fetchStatusColor.value = '#666'
    try {
      const ids = await fetchLlmModels(p.apiBase, p.apiKey)
      if (settingsChanged()) {
        fetchStatus.value = ''
        return
      }
      updateLlmProvider(p.id, { models: ids })
      // Keep a now-missing selected id (don't auto-clobber); rendered as a stale sentinel.
      fetchStatus.value = `已获取 ${ids.length} 个模型`
      fetchStatusColor.value = '#36a185'
    } catch (err) {
      if (settingsChanged()) {
        fetchStatus.value = ''
        return
      }
      const msg = errorMessage(err)
      fetchStatus.value = `获取失败：${msg}`
      fetchStatusColor.value = '#f44'
      appendLog(`❌ LLM 模型列表获取失败：${msg}`)
    } finally {
      fetching.value = false
    }
  }

  // Key visibility and fetch status are per-provider transient UI; reset on switch so they can't leak across profiles.
  const resetTransient = () => {
    keyVisible.value = false
    fetchStatus.value = ''
  }

  const switchProvider = (id: string) => {
    llmActiveProviderId.value = id
    resetTransient()
  }

  const addProvider = () => {
    addLlmProvider()
    resetTransient()
  }

  const removeProvider = () => {
    const p = activeLlmProvider.value
    if (!p) return
    if (!confirm(`确定删除服务商「${p.name || '未命名'}」？其 API Key 与模型配置将一并删除。`)) return
    removeLlmProvider(p.id)
    resetTransient()
  }

  return (
    <div class={SUB_SECTION_CLASS}>
      <div class={HEADING_CLASS}>LLM 设置</div>
      <div class={HINT_CLASS}>
        配置兼容 OpenAI API 的大语言模型，用于 AI 集成。可保存多个服务商配置（各自记住 API Key
        与模型），选中的一个作为主模型。模型列表通过 <code>GET {'{API 地址}'}/models</code> 获取。首次连接新的 API
        地址时，脚本管理器可能会请求跨域访问权限，请选择「总是允许」，否则每次请求都会再次询问
      </div>
      <div class={ROW_CLASS}>
        <Label htmlFor='llmProviderSelect'>服务商</Label>
        {llmProviders.value.length > 0 && (
          <NativeSelect
            id='llmProviderSelect'
            className='min-w-25 flex-1'
            value={provider?.id ?? ''}
            onChange={e => switchProvider(e.currentTarget.value)}
          >
            {llmProviders.value.map(p => (
              <option key={p.id} value={p.id}>
                {p.name || '未命名'}
              </option>
            ))}
          </NativeSelect>
        )}
        <Button variant='outline' size='sm' onClick={addProvider}>
          添加
        </Button>
        {provider && (
          <Button variant='outline' size='sm' className={DELETE_BTN_CLASS} onClick={removeProvider}>
            删除
          </Button>
        )}
      </div>
      {provider ? (
        <>
          <div class={ROW_CLASS}>
            <Label htmlFor='llmProviderName'>名称</Label>
            <Input
              id='llmProviderName'
              placeholder='为该服务商起个名字'
              className='min-w-37.5 flex-1'
              value={provider.name}
              onInput={e => updateLlmProvider(provider.id, { name: e.currentTarget.value })}
            />
          </div>
          <div class={ROW_CLASS}>
            <Label htmlFor='llmApiBase'>API 地址</Label>
            <Input
              id='llmApiBase'
              placeholder='https://api.openai.com/v1'
              className='min-w-37.5 flex-1'
              value={provider.apiBase}
              onInput={e => updateLlmProvider(provider.id, { apiBase: e.currentTarget.value })}
            />
          </div>
          <div class={ROW_CLASS}>
            <Label htmlFor='llmApiKey'>API Key</Label>
            <Input
              id='llmApiKey'
              type={keyVisible.value ? 'text' : 'password'}
              placeholder='sk-...'
              className='min-w-37.5 flex-1'
              value={provider.apiKey}
              onInput={e => updateLlmProvider(provider.id, { apiKey: e.currentTarget.value })}
            />
            <Button
              variant='outline'
              size='sm'
              onClick={() => {
                keyVisible.value = !keyVisible.value
              }}
            >
              {keyVisible.value ? '隐藏' : '显示'}
            </Button>
          </div>
          <div class={ROW_CLASS}>
            <Label htmlFor='llmModel'>模型</Label>
            <Combobox
              id='llmModel'
              className='min-w-37.5 flex-1'
              value={provider.model}
              // Built inline: the cached list only changes on 刷新, and the Combobox handles identity changes.
              options={provider.models.map(m => modelOption(m))}
              onChange={v => updateLlmProvider(provider.id, { model: v })}
              placeholder='选择模型'
              searchPlaceholder='输入关键词过滤模型…'
              emptyText='未找到匹配模型'
              unloadedText='请点击「刷新」获取模型列表'
              // Surface a saved-but-missing id so the user sees it instead of a silent placeholder.
              missingLabel={v => `${v}（已保存，不在当前列表中）`}
              renderItem={opt => <ModelOptionRow option={opt} selected={opt.value === provider.model} />}
            />
            <Button
              variant='outline'
              size='sm'
              disabled={fetching.value || !provider.apiBase.trim() || !provider.apiKey.trim()}
              onClick={() => void refreshModels()}
            >
              {fetching.value ? '加载中…' : '刷新'}
            </Button>
          </div>
          {fetchStatus.value && <div style={{ color: fetchStatusColor.value }}>{fetchStatus.value}</div>}
        </>
      ) : (
        <div class={EMPTY_CLASS}>暂无服务商，点击「添加」创建配置</div>
      )}
    </div>
  )
}

/** "备用模型" sub-section: ordered models, from any saved provider, that take over when the main model fails. */
function LlmFallbackSettings() {
  const refs = llmFallbackModels.value
  const providers = llmProviders.value
  const main = activeLlmProvider.value
  if (!main) return null

  const options = providers.flatMap(p => {
    const current = p.model.trim()
    // The chosen model may be missing from a provider's list, or the list never fetched.
    const unlisted = current && !p.models.some(m => m.id === current) ? [{ id: current }] : []
    return [...unlisted, ...p.models]
      .filter(m => p.id !== main.id || m.id !== current)
      .filter(m => !refs.some(r => r.providerId === p.id && r.model === m.id))
      .map(m => ({
        ...modelOption(m, p.name || '未命名'),
        value: `${p.id}:${m.id}`,
        ref: { providerId: p.id, model: m.id },
      }))
  })

  const swap = (i: number, j: number) => {
    const next = [...refs]
    next[i] = refs[j]
    next[j] = refs[i]
    llmFallbackModels.value = next
  }

  return (
    <div class={SUB_SECTION_CLASS}>
      <div class={HEADING_CLASS}>备用模型</div>
      <div class={HINT_CLASS}>
        每次请求都先使用上方的主模型；若失败（额度用尽、限流、服务出错，或超过 {LLM_FALLBACK_TIMEOUT_MS / 1000}{' '}
        秒未回复），再按顺序尝试下列模型。适用于所有 LLM
        功能，「画面识别」的描述模型与「自动融入」的决策模型除外。留空则不启用
      </div>
      {refs.length > 0 && (
        <div class='mb-2'>
          {refs.map((ref, i) => {
            const gap = describeLlmBackupGap(ref, main)
            const name = providers.find(p => p.id === ref.providerId)?.name || '未命名'
            return (
              <ListRow
                key={`${ref.providerId}:${ref.model}`}
                action='移除'
                onAction={() => {
                  llmFallbackModels.value = refs.filter(r => r !== ref)
                }}
              >
                <span class='min-w-0 flex-1 break-all'>
                  {i + 1}. {name} / {ref.model}
                  {gap && <span class='text-ga6'>（{gap}，将跳过）</span>}
                </span>
                <span class='flex shrink-0'>
                  <Button
                    variant='ghost'
                    size='sm'
                    title='上移'
                    aria-label={`上移 ${ref.model}`}
                    disabled={i === 0}
                    onClick={() => swap(i, i - 1)}
                  >
                    <IconChevronUp size={14} aria-hidden='true' />
                  </Button>
                  <Button
                    variant='ghost'
                    size='sm'
                    title='下移'
                    aria-label={`下移 ${ref.model}`}
                    disabled={i === refs.length - 1}
                    onClick={() => swap(i, i + 1)}
                  >
                    <IconChevronDown size={14} aria-hidden='true' />
                  </Button>
                </span>
              </ListRow>
            )
          })}
        </div>
      )}
      <Combobox
        id='llmFallbackAdd'
        className='w-full'
        value=''
        options={options}
        onChange={value => {
          const option = options.find(o => o.value === value)
          if (option) llmFallbackModels.value = [...refs, option.ref]
        }}
        placeholder='添加备用模型…'
        searchPlaceholder='输入关键词过滤模型或服务商…'
        emptyText='未找到匹配模型'
        unloadedText='没有可添加的模型，请先在上方添加服务商并「刷新」模型列表'
        renderItem={opt => <ModelOptionRow option={opt} />}
      />
    </div>
  )
}

/** "隐形字符" sub-section: the char 随机字符 / AI规避 insert, picked from presets or typed in. */
function InvisibleCharSettings() {
  const isCustom = invisibleCharPreset.value === INVISIBLE_CHAR_CUSTOM

  return (
    <div class={SUB_SECTION_CLASS}>
      <div class={HEADING_CLASS}>隐形字符</div>
      <div class={HINT_CLASS}>「随机字符」与「AI规避」插入的字符。若被 B站 过滤导致失效，可换用其他字符或自定义</div>
      <div class={ROW_CLASS}>
        <NativeSelect
          className='min-w-25 flex-1'
          value={invisibleCharPreset.value}
          onChange={e => {
            invisibleCharPreset.value = e.currentTarget.value
          }}
        >
          {INVISIBLE_CHAR_PRESETS.map(p => (
            <option key={p.char} value={p.char}>
              {p.name} {formatCodePoints(p.char)}
              {p.char === DEFAULT_INVISIBLE_CHAR && '（默认）'}
            </option>
          ))}
          <option value={INVISIBLE_CHAR_CUSTOM}>自定义</option>
        </NativeSelect>
        {isCustom && (
          <Input
            placeholder='字符或码位，如 U+200B'
            className={FILL_INPUT_CLASS}
            value={invisibleCharCustom.value}
            onInput={e => {
              invisibleCharCustom.value = e.currentTarget.value
            }}
          />
        )}
      </div>
      {isCustom && (
        <div class={HINT_CLASS}>
          将插入 {formatCodePoints(invisibleChar.value)}
          {!parseCustomChar(invisibleCharCustom.value) && '（输入为空或码位无效，已回退为默认字符）'}
        </div>
      )}
    </div>
  )
}

export function SettingsTab() {
  const syncing = useSignal(false)
  const syncError = useSignal<string | null>(null)
  const testingRemote = useSignal(false)
  const testingLocal = useSignal(false)

  const globalReplaceFrom = useSignal('')
  const globalReplaceTo = useSignal('')

  const roomReplaceFrom = useSignal('')
  const roomReplaceTo = useSignal('')
  const editingRoomId = useSignal(cachedRoomId.value !== null ? String(cachedRoomId.value) : '')
  const newRoomId = useSignal('')

  const userBlacklistInput = useSignal('')
  const userBlacklistUnameInput = useSignal('')
  const messageBlacklistInput = useSignal('')

  // String mirror so typing "1." isn't collapsed to `1` mid-keystroke, eating the dot.
  const autoSeekThresholdDraft = useSignal(autoSeekBufferThreshold.value.toString())

  const syncRemote = async () => {
    syncing.value = true
    try {
      const response = await fetch(BASE_URL.REMOTE_KEYWORDS)
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      remoteKeywords.value = await response.json()
      remoteKeywordsLastSync.value = Date.now()
      // Cleared on success, not at start, so the last of two overlapping syncs decides the status.
      syncError.value = null
    } catch (err) {
      const msg = errorMessage(err)
      syncError.value = msg
      appendLog(`❌ 云端替换规则同步失败: ${msg}`)
    } finally {
      syncing.value = false
    }
  }

  // The room editor only renders while a room is selected, so `editingRoomId` is set here.
  const updateRoomRules = (edit: (rules: ReplacementRule[]) => ReplacementRule[]) => {
    const rid = editingRoomId.value
    const rules = edit(localRoomRules.value[rid] ?? [])
    localRoomRules.value =
      rules.length > 0 ? { ...localRoomRules.value, [rid]: rules } : omitKey(localRoomRules.value, rid)
  }

  const addRoom = () => {
    const rid = newRoomId.value
    if (!rid) return
    if (!knownRoomIds.includes(rid)) localRoomRules.value = { ...localRoomRules.value, [rid]: [] }
    editingRoomId.value = rid
    newRoomId.value = ''
  }

  const deleteRoom = () => {
    localRoomRules.value = omitKey(localRoomRules.value, editingRoomId.value)
    editingRoomId.value = cachedRoomId.value !== null ? String(cachedRoomId.value) : ''
  }

  useEffect(() => {
    // Skip fetches while the cloud layer is off; the interval re-checks each tick.
    if (remoteRulesEnabled.value && remoteRulesStale()) void syncRemote()
    const timer = setInterval(() => {
      if (remoteRulesEnabled.value) void syncRemote()
    }, SYNC_INTERVAL)
    return () => clearInterval(timer)
  }, [])

  // cachedRoomId resolves lazily (may be null at mount); adopt it unless the user picked one.
  useEffect(() => {
    if (!editingRoomId.value && cachedRoomId.value !== null) editingRoomId.value = String(cachedRoomId.value)
  }, [editingRoomId.value, cachedRoomId.value])

  const knownRoomIds = Object.keys(localRoomRules.value)
  const currentRoomStr = cachedRoomId.value !== null ? String(cachedRoomId.value) : null
  if (currentRoomStr && !knownRoomIds.includes(currentRoomStr)) {
    knownRoomIds.unshift(currentRoomStr)
  }

  const blacklistEntries = Object.entries(autoBlendUserBlacklist.value).sort(([uidA, unameA], [uidB, unameB]) =>
    (unameA || uidA).localeCompare(unameB || uidB, 'zh-Hans-CN')
  )

  const removeFromBlacklist = (uid: string) => {
    const uname = autoBlendUserBlacklist.value[uid]
    autoBlendUserBlacklist.value = omitKey(autoBlendUserBlacklist.value, uid)
    appendLog(`🚲 已解除融入黑名单：${uname || uid}`)
  }

  const clearBlacklist = () => {
    if (!confirm(`确定清空 ${blacklistEntries.length} 个黑名单用户？`)) return
    autoBlendUserBlacklist.value = {}
    appendLog('🚲 已清空融入黑名单')
  }

  const addToUserBlacklist = () => {
    const uid = userBlacklistInput.value.trim()
    if (!uid) {
      appendLog('⚠️ UID 不能为空')
      return
    }
    // B站 mid is always numeric; reject anything else to keep keys clean.
    if (!/^\d+$/.test(uid)) {
      appendLog('⚠️ UID 必须为数字')
      return
    }
    // Optional; empty uname renders as「(无昵称)」until a danmaku-box click fills it.
    const uname = userBlacklistUnameInput.value.trim()
    const display = uname || uid
    if (!Object.hasOwn(autoBlendUserBlacklist.value, uid)) {
      autoBlendUserBlacklist.value = { ...autoBlendUserBlacklist.value, [uid]: uname }
      appendLog(`🚲 已加入融入黑名单：${display}`)
    } else if (uname && uname !== autoBlendUserBlacklist.value[uid]) {
      // Let a manual nickname relabel an existing (often bare) entry.
      autoBlendUserBlacklist.value = { ...autoBlendUserBlacklist.value, [uid]: uname }
      appendLog(`🚲 已更新融入黑名单昵称：${display}`)
    } else {
      appendLog(`🚲 已在融入黑名单：${display}`)
    }
    userBlacklistInput.value = ''
    userBlacklistUnameInput.value = ''
  }

  // Sort so the list stays stable across adds (Record key order is insertion-defined).
  const messageBlacklistEntries = Object.keys(autoBlendMessageBlacklist.value).sort((a, b) =>
    a.localeCompare(b, 'zh-Hans-CN')
  )

  const addToMessageBlacklist = () => {
    // Trim to match auto-blend's counter keying, else a trailing space never matches.
    const text = messageBlacklistInput.value.trim()
    if (!text) {
      appendLog('⚠️ 消息黑名单内容不能为空')
      return
    }
    // Reject a malformed regex up front; the matcher would otherwise silently skip it.
    const validation = validateRegexEntry(text)
    if (!validation.ok) {
      appendLog(`⚠️ 正则表达式无效：${validation.error}`)
      return
    }
    // `Object.hasOwn`, not `in`: else keys like "toString" falsely report as existing.
    if (Object.hasOwn(autoBlendMessageBlacklist.value, text)) {
      appendLog(`🚲 已在融入消息黑名单：${text}`)
    } else {
      autoBlendMessageBlacklist.value = { ...autoBlendMessageBlacklist.value, [text]: 1 }
      appendLog(`🚲 已加入融入消息黑名单${isRegexEntry(text) ? '（正则）' : ''}：${text}`)
    }
    messageBlacklistInput.value = ''
  }

  const removeFromMessageBlacklist = (text: string) => {
    autoBlendMessageBlacklist.value = omitKey(autoBlendMessageBlacklist.value, text)
    appendLog(`🚲 已解除融入消息黑名单：${text}`)
  }

  const clearMessageBlacklist = () => {
    if (!confirm(`确定清空 ${messageBlacklistEntries.length} 条黑名单消息？`)) return
    autoBlendMessageBlacklist.value = {}
    appendLog('🚲 已清空融入消息黑名单')
  }

  const remoteStatus = remoteRulesStatus(syncing.value, syncError.value)

  return (
    <Accordion>
      {section(
        settingsFeaturesOpen,
        '功能切换',
        <>
          <div class='flex flex-col gap-2'>
            {signalCheckbox('danmakuDirectMode', danmakuDirectMode, '+1模式（在聊天消息旁显示偷弹幕和+1按钮）')}
            <div class='flex pl-5'>
              {signalCheckbox(
                'danmakuDirectConfirm',
                danmakuDirectConfirm,
                '+1弹幕发送前需确认（防误触）',
                !danmakuDirectMode.value
              )}
            </div>
            <div class='flex pl-5'>
              {signalCheckbox(
                'danmakuDirectAlwaysShow',
                danmakuDirectAlwaysShow,
                '总是显示偷/+1按钮',
                !danmakuDirectMode.value
              )}
            </div>
            {signalCheckbox('forceScrollDanmaku', forceScrollDanmaku, '脚本载入时强制配置弹幕位置为滚动方向')}
            {signalCheckbox('selfDanmakuBorder', selfDanmakuBorder, '为自己发送的弹幕显示边框（收到服务器回显后绘制）')}
            {signalCheckbox('danmakuUsernameEnabled', danmakuUsernameEnabled, '在视频弹幕上显示用户名')}
            <div class='pl-5'>
              <div class='flex items-center gap-2'>
                <Label htmlFor='danmakuUsernameFormat'>格式</Label>
                <Input
                  id='danmakuUsernameFormat'
                  placeholder={DEFAULT_DANMAKU_USERNAME_FORMAT}
                  className={FILL_INPUT_CLASS}
                  disabled={!danmakuUsernameEnabled.value}
                  value={danmakuUsernameFormat.value}
                  onInput={e => {
                    danmakuUsernameFormat.value = e.currentTarget.value
                  }}
                />
              </div>
              <div class='mt-1 text-ga6'>
                可用 <code>{'{username}'}</code> 用户名、<code>{'{content}'}</code> 弹幕内容、<code>{'{level}'}</code>{' '}
                粉丝勋章等级、<code>{'{medal}'}</code>{' '}
                粉丝勋章名称。用户名颜色对应大航海等级，未佩戴勋章时省略勋章，留空则使用默认格式
              </div>
            </div>
            {signalCheckbox('optimizeLayout', optimizeLayout, '优化布局')}
            {signalCheckbox('hideUidWatermark', hideUidWatermark, '隐藏UID标记水印')}
            {signalCheckbox('floatingInputEnabled', floatingInputEnabled, '开启悬浮弹幕输入框')}
            {signalCheckbox('forceCstTime', forceCstTime, '强制使用中国标准时间（GMT+8）')}
            {signalCheckbox(
              'liveEventRecordingEnabled',
              liveEventRecordingEnabled,
              '在「礼物」页记录付费事件（所有直播间）'
            )}
          </div>

          <Separator className='my-3' />

          <div class={HEADING_CLASS}>LAPLACE Chat 控制台</div>
          <div class={HINT_CLASS}>
            开启后，可在 LAPLACE Chat
            控制台醒目留言的菜单中点击「作为弹幕发送」，由本浏览器中已打开该直播间的页面以当前账号发出（用【】包裹，超长自动分段）。登录信息不会离开浏览器
          </div>
          {signalCheckbox('laplaceChatRelayEnabled', laplaceChatRelayEnabled, '允许控制台通过本脚本发送弹幕')}

          <Separator className='my-3' />

          <div class={HEADING_CLASS}>主播额外信息</div>
          <div class={HINT_CLASS}>
            在右下角状态栏中直接显示当前主播的额外信息，点击可查看详情。数据来自 LAPLACE Live!
            的公开聚合接口，按需启用所需类目，未启用的类目不会发起任何请求
          </div>
          <div class='flex flex-col gap-1'>
            {signalCheckbox('infoFertilityEnabled', infoFertilityEnabled, '显示魔法期')}
            {signalCheckbox('infoGuildEnabled', infoGuildEnabled, '显示公会信息')}
            {signalCheckbox('infoMcnEnabled', infoMcnEnabled, '显示 MCN 信息')}
          </div>
        </>
      )}

      {/* 替换规则: grouped to show the layered fallback (cloud < global < room). */}
      {section(
        settingsRulesOpen,
        '替换规则',
        <>
          <div class={SUB_SECTION_CLASS}>
            <div class={HEADING_CLASS}>
              云端规则替换{' '}
              <a
                href='https://github.com/laplace-live/public/blob/master/artifacts/livesrtream-keywords.json'
                target='_blank'
                class={LINK_CLASS}
                rel='noopener'
              >
                我要贡献规则
              </a>
            </div>
            <div class={HINT_CLASS}>每10分钟会自动同步云端替换规则</div>
            <Checkbox
              id='remoteRulesEnabled'
              checked={remoteRulesEnabled.value}
              onInput={e => {
                const enabled = e.currentTarget.checked
                remoteRulesEnabled.value = enabled
                syncError.value = null
                if (enabled && remoteRulesStale()) void syncRemote()
              }}
              label='启用云端规则替换'
            />
            <div class={ROW_CLASS}>
              <Button
                variant='outline'
                size='sm'
                disabled={syncing.value || !remoteRulesEnabled.value}
                onClick={() => void syncRemote()}
              >
                {syncing.value ? '同步中…' : '同步'}
              </Button>
              {testButton(REMOTE_KEYWORD_TEST, testingRemote)}
              <span style={{ color: remoteStatus.color }}>{remoteStatus.text}</span>
            </div>
          </div>

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <div class={ROW_CLASS}>
              <div class='font-bold'>本地全局规则</div>
              {testButton(LOCAL_KEYWORD_TEST, testingLocal)}
            </div>
            <div class={HINT_CLASS}>适用于所有直播间，优先级高于云端规则</div>
            {ruleEditor({
              rules: localGlobalRules.value,
              emptyText: '暂无全局替换规则，请在下方添加',
              from: globalReplaceFrom,
              to: globalReplaceTo,
              update: edit => {
                localGlobalRules.value = edit(localGlobalRules.value)
              },
            })}
          </div>

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <div class={HEADING_CLASS}>本地直播间规则</div>
            <div class={HINT_CLASS}>仅在对应直播间生效；优先级高于全局规则</div>
            <div class={ROW_CLASS}>
              <NativeSelect
                value={editingRoomId.value}
                onChange={e => {
                  editingRoomId.value = e.currentTarget.value
                }}
                className='min-w-30'
              >
                <option value='' disabled>
                  选择直播间
                </option>
                {knownRoomIds.map(rid => (
                  <option key={rid} value={rid}>
                    {rid}
                    {rid === currentRoomStr ? ' (当前)' : ''}
                  </option>
                ))}
              </NativeSelect>
              <div class='flex items-center gap-1'>
                <Input
                  placeholder='房间号'
                  className='w-20'
                  value={newRoomId.value}
                  onInput={e => {
                    newRoomId.value = e.currentTarget.value.replace(/\D/g, '')
                  }}
                  onKeyDown={onEnterKey(addRoom)}
                />
                <Button variant='outline' size='sm' onClick={addRoom}>
                  添加房间
                </Button>
              </div>
              {editingRoomId.value && editingRoomId.value !== currentRoomStr && (
                <Button variant='ghost' size='sm' className={DELETE_BTN_CLASS} onClick={deleteRoom}>
                  删除此房间
                </Button>
              )}
            </div>

            {editingRoomId.value ? (
              ruleEditor({
                rules: localRoomRules.value[editingRoomId.value] ?? [],
                emptyText: '暂无此房间的替换规则，请在下方添加',
                from: roomReplaceFrom,
                to: roomReplaceTo,
                update: updateRoomRules,
              })
            ) : (
              <div class={EMPTY_CLASS}>请选择或添加一个直播间</div>
            )}
          </div>

          <Separator />

          <InvisibleCharSettings />
        </>
      )}

      {section(
        settingsBlacklistOpen,
        '自动融入黑名单',
        <>
          <div class={SUB_SECTION_CLASS}>
            <CountHeading title='观众黑名单' count={blacklistEntries.length} />
            <div class={HINT_CLASS}>
              名单中的用户发送的弹幕不会计入「自动融入」统计。在弹幕框点击用户名可将该用户加入 /
              移出名单，或在下方手动输入 UID（可选填昵称）添加。
            </div>
            <ScrollList
              className='mb-2 max-h-50'
              emptyText='暂无黑名单用户'
              items={blacklistEntries}
              renderRow={([uid, uname]) => (
                <ListRow key={uid} action='移出' onAction={() => removeFromBlacklist(uid)}>
                  <span class='flex flex-1 items-baseline gap-2 break-all'>
                    <a href={`https://space.bilibili.com/${uid}`} target='_blank' rel='noopener' class={LINK_CLASS}>
                      {uname || '(无昵称)'}
                    </a>
                    <span class='font-mono text-[11px] text-ga6'>{uid}</span>
                  </span>
                </ListRow>
              )}
            />
            <div class={ADD_ROW_CLASS}>
              {draftInput(userBlacklistInput, 'UID，如 2763', addToUserBlacklist, 'numeric')}
              {draftInput(userBlacklistUnameInput, '昵称（可选）', addToUserBlacklist)}
              <Button variant='outline' size='sm' onClick={addToUserBlacklist}>
                添加
              </Button>
              {blacklistEntries.length > 0 && (
                <Button variant='outline' size='sm' onClick={clearBlacklist}>
                  清空名单
                </Button>
              )}
            </div>
          </div>

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <CountHeading title='消息黑名单' count={messageBlacklistEntries.length} />
            <div class={HINT_CLASS}>
              与名单中弹幕完全一致的消息不会计入「自动融入」统计（精确匹配）。用 <code>/正则/</code>{' '}
              包裹则按正则匹配弹幕中任意位置，如 <code>/口.*交/i</code> 可拦截「口交」「口灰泽满交」等变体（
              <code>i</code> 表示忽略大小写）。在弹幕框点击弹幕可将该消息加入 / 移出名单，或在下方手动添加。
            </div>
            <ScrollList
              className='mb-2 max-h-50'
              emptyText='暂无黑名单消息'
              items={messageBlacklistEntries}
              renderRow={text => (
                <ListRow key={text} action='移出' onAction={() => removeFromMessageBlacklist(text)}>
                  <span class={LIST_ROW_TEXT}>{text}</span>
                  {isRegexEntry(text) && <span class='shrink-0 font-mono text-sm text-brand'>正则</span>}
                </ListRow>
              )}
            />
            <div class={ADD_ROW_CLASS}>
              {draftInput(messageBlacklistInput, '精确匹配，或 /正则/i', addToMessageBlacklist)}
              <Button variant='outline' size='sm' onClick={addToMessageBlacklist}>
                添加
              </Button>
              {messageBlacklistEntries.length > 0 && (
                <Button variant='outline' size='sm' onClick={clearMessageBlacklist}>
                  清空名单
                </Button>
              )}
            </div>
          </div>
        </>
      )}

      {section(
        settingsLlmOpen,
        'LLM 大语言模型',
        <>
          <LlmProviderSettings />

          <LlmFallbackSettings />

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <div class={HEADING_CLASS}>LLM 提示词</div>
            <div class={HINT_CLASS}>
              全局提示词会自动拼接到每个功能特定提示词的前面，作为所有 LLM
              调用的统一前缀（例如设定角色、风格规范、安全约束等）。每条提示词的第一行会作为列表中的预览名称，列表中选中的那条会被使用。可以为同一个范围保存多条提示词在不同场景间切换。
            </div>

            {promptField(GLOBAL_PROMPT, 'mb-3')}

            <Separator className='mb-3' />

            {FEATURE_PROMPTS.map((prompt, i) =>
              promptField(prompt, i < FEATURE_PROMPTS.length - 1 ? 'mb-3' : undefined)
            )}
          </div>
        </>
      )}

      <DecisionModelSettings />

      <VisionSettings />

      {section(
        settingsAutoSeekOpen,
        '播放器追帧',
        <>
          <div class={HINT_CLASS}>
            自动微调播放速度以追上直播实时位置，减少观看延迟。事件驱动（无定时轮询），同时支持视频和仅音频模式。
          </div>
          <div class='flex flex-col gap-2'>
            {signalCheckbox('autoQualityEnabled', autoQualityEnabled, '进入直播间时自动切换到最高画质')}
            {signalCheckbox('autoSeekEnabled', autoSeekEnabled, '启用自动追帧')}
            {signalCheckbox('autoSeekWhenHidden', autoSeekWhenHidden, '页面在后台时继续追帧', !autoSeekEnabled.value)}
            {signalCheckbox(
              'autoSeekAvoidPops',
              autoSeekAvoidPops,
              `减少变速杂音（不追帧时以 ${IDLE_SLOW_RATE}× 播放）`,
              !autoSeekEnabled.value
            )}
            <div class='flex items-center gap-1'>
              <Label htmlFor='autoSeekBufferThreshold'>目标延迟</Label>
              <Input
                id='autoSeekBufferThreshold'
                type='number'
                min={String(MIN_STABLE_THRESHOLD)}
                max='10'
                step='0.1'
                className='w-20'
                value={autoSeekThresholdDraft.value}
                disabled={!autoSeekEnabled.value}
                onInput={e => {
                  const raw = e.currentTarget.value
                  autoSeekThresholdDraft.value = raw
                  // Commit only a complete, in-range number; keep mid-typing states in the draft.
                  const v = parseFloat(raw)
                  if (Number.isFinite(v) && v >= MIN_STABLE_THRESHOLD && v <= 10) {
                    autoSeekBufferThreshold.value = v
                  }
                }}
                onBlur={() => {
                  let v = parseFloat(autoSeekThresholdDraft.value)
                  if (!Number.isFinite(v) || v < MIN_STABLE_THRESHOLD) v = MIN_STABLE_THRESHOLD
                  else if (v > 10) v = 10
                  autoSeekBufferThreshold.value = v
                  autoSeekThresholdDraft.value = v.toString()
                }}
              />
              <Label htmlFor='autoSeekBufferThreshold'>秒（延迟过低容易卡顿）</Label>
            </div>
            {autoSeekEnabled.value && <AutoSeekMetrics />}
          </div>
        </>
      )}

      {section(
        settingsLogOpen,
        '日志设置',
        <div class='flex flex-wrap items-center gap-2'>
          <Label htmlFor='maxLogLines'>最大日志行数:</Label>
          <Input
            id='maxLogLines'
            type='number'
            min='1'
            max='1000'
            className='w-20'
            value={maxLogLines.value}
            onInput={e => {
              maxLogLines.value = Math.min(1000, Math.max(1, parseInt(e.currentTarget.value, 10) || 1))
            }}
          />
          <span class='text-ga6'>(1-1000)</span>
        </div>
      )}

      {section(
        settingsUserNotesOpen,
        '用户备注',
        <>
          <div class={HINT_CLASS}>
            为 UID 添加本地备注，点击右下角状态栏中的备注即可查看与编辑。当前 UID
            存在备注时，状态栏会直接显示备注的第一行。备注仅保存在本地，可单独导入导出便于分享或备份
          </div>
          <div class='mb-2 text-ga6'>本地已保存 {Object.keys(userNotes.value).length} 条备注</div>
          <BackupButtons name='备注' onExport={exportNotes} onImport={importNotes} />
        </>
      )}

      {section(
        settingsImportExportOpen,
        '导入 / 导出设置',
        <>
          <div class={HINT_CLASS}>
            导出当前所有设置（包括替换规则、自动融入黑名单等）为 JSON 文件。导入会覆盖当前所有设置。
          </div>
          <BackupButtons
            name='设置'
            onExport={() => appendLog(`💾 已导出 ${exportSettings()} 项设置`)}
            onImport={importSettings}
          />
        </>
      )}

      {section(
        settingsDebugOpen,
        '调试',
        // Closed <details> and hidden tabs stay mounted; render only while visible so the readout stops polling.
        settingsDebugOpen.value && dialogOpen.value && activeTab.value === 'settings' && <LiveMessageDebug />
      )}
    </Accordion>
  )
}
