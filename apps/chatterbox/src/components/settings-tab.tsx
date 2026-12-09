import { useSignal } from '@preact/signals'
import { cn } from 'cn'
import { useEffect, useRef } from 'preact/hooks'

import { ensureRoomId, getCsrfToken, sendDanmaku } from '../lib/api'
import { BUFFER_LOW_WINDOW_MS, IDLE_SLOW_RATE, isIdleRate, MIN_STABLE_THRESHOLD } from '../lib/auto-seek-rate'
import { BASE_URL, DEFAULT_INVISIBLE_CHAR, INVISIBLE_CHAR_CUSTOM, INVISIBLE_CHAR_PRESETS } from '../lib/const'
import { forceCstTime, formatDateTime } from '../lib/display-time'
import { fetchLlmModels, formatLlmPricing } from '../lib/llm'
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
  llmActivePromptAiChat,
  llmActivePromptAutoBlend,
  llmActivePromptAutoSend,
  llmActivePromptGlobal,
  llmActivePromptKanchi,
  llmActivePromptNormalSend,
  llmActiveProviderId,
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
import {
  applyUserNotesFile,
  exportUserNotes,
  parseUserNotesFile,
  type UserNotesImportMode,
  userNotes,
} from '../lib/user-notes'
import { formatCodePoints, parseCustomChar } from '../lib/utils'
import { DecisionModelSettings } from './decision-model-settings'
import { LiveMessageDebug } from './live-message-debug'
import { PromptManager } from './prompt-manager'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Combobox } from './ui/combobox'
import { Input } from './ui/input'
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

const ACCORDION_ITEM_CLASS = 'mb-1'
const ACCORDION_CONTENT_CLASS = 'pt-2 pb-2'

// Dividers between rows are <Separator /> siblings, not trailing borders.
const LIST_ROW_CLASS = 'flex items-center gap-2 py-[.2em]'
const LIST_ROW_TEXT = 'flex-1 break-all font-mono'
const ADD_ROW_CLASS = 'flex gap-1 items-center flex-wrap'
const FILL_INPUT_CLASS = 'flex-1 min-w-[80px]'

const DELETE_BTN_CLASS = 'text-[red]'

const MODALITY_TAGS = [
  { modality: 'image', label: '图片' },
  { modality: 'video', label: '视频' },
] as const
const MODALITY_TAG_CLASS = 'rounded border border-solid border-ga3 px-1 text-[11px] leading-tight'

interface RemoteKeywords {
  global?: { keywords?: Record<string, string> }
  rooms?: Array<{ room: string; keywords?: Record<string, string> }>
}

async function fetchRemoteKeywords(): Promise<RemoteKeywords> {
  const response = await fetch(BASE_URL.REMOTE_KEYWORDS)
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`)
  return await response.json()
}

interface SyncStatus {
  text: string
  color: string
}

/** 云端规则 status line; derived on render so 最后同步 follows the time zone setting. */
function remoteRulesStatus(syncing: boolean, syncError: string | null): SyncStatus {
  if (!remoteRulesEnabled.value) return { text: '已禁用', color: '#666' }
  if (syncing) return { text: '正在同步…', color: '#666' }
  if (syncError !== null) return { text: `同步失败: ${syncError}`, color: '#f44' }
  const rk = remoteKeywords.value
  const ls = remoteKeywordsLastSync.value
  if (!rk || !ls) return { text: '未同步', color: '#666' }
  const rid = cachedRoomId.value
  const globalCount = Object.keys(rk.global?.keywords ?? {}).length
  let roomCount = 0
  if (rid !== null) {
    const roomData = rk.rooms?.find(r => String(r.room) === String(rid))
    roomCount = Object.keys(roomData?.keywords ?? {}).length
  }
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

/**
 * Live readout for the auto-seek section; reads the metric signals here so each tick re-renders only this.
 * Colour: red = below slowdown threshold, amber = above target, green = near target.
 */
function AutoSeekMetrics() {
  const bufferLen = autoSeekCurrentBufferLen.value
  const bufferLow = autoSeekCurrentBufferLow.value
  const rate = autoSeekCurrentRate.value
  const threshold = autoSeekBufferThreshold.value
  // The target holds the recent low, not the instantaneous level (see `createBufferLowTracker`).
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
      const msg = err instanceof Error ? err.message : String(err)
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
        与模型），同一时间只有选中的一个生效。模型列表通过 <code>GET {'{API 地址}'}/models</code> 获取。首次连接新的 API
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
              options={provider.models.map(m => {
                const priceStr = formatLlmPricing(m.pricing)
                const tags = MODALITY_TAGS.filter(t => m.inputModalities?.includes(t.modality)).map(t => t.label)
                return {
                  value: m.id,
                  // Use the id, not `m.name`: friendly names are longer and push pricing off-row.
                  label: m.id,
                  // Tags are searchable, so typing 图片 lists the vision-capable models.
                  searchText: [m.id, m.name, priceStr, ...tags].filter(Boolean).join(' '),
                  model: m,
                  priceStr,
                  tags,
                }
              })}
              onChange={v => updateLlmProvider(provider.id, { model: v })}
              placeholder='选择模型'
              searchPlaceholder='输入关键词过滤模型…'
              emptyText='未找到匹配模型'
              unloadedText='请点击「刷新」获取模型列表'
              // Surface a saved-but-missing id so the user sees it instead of a silent placeholder.
              missingLabel={v => `${v}（已保存，不在当前列表中）`}
              renderItem={opt => (
                <div class='flex flex-col gap-0.5'>
                  <span class={cn('break-all', opt.value === provider.model && 'font-bold')}>{opt.value}</span>
                  {(opt.priceStr || opt.tags.length > 0) && (
                    <span class='flex flex-wrap items-center gap-1 text-ga6'>
                      {opt.priceStr && <span>{opt.priceStr}</span>}
                      {opt.tags.map(tag => (
                        <span key={tag} class={MODALITY_TAG_CLASS}>
                          {tag}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              )}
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
      const data = await fetchRemoteKeywords()
      remoteKeywords.value = data
      remoteKeywordsLastSync.value = Date.now()
      // Cleared on success, not at start, so the last of two overlapping syncs decides the status.
      syncError.value = null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      syncError.value = msg
      appendLog(`❌ 云端替换规则同步失败: ${msg}`)
    } finally {
      syncing.value = false
    }
  }

  const testKeywordPair = async (
    original: string,
    replaced: string,
    roomId: number,
    csrfToken: string
  ): Promise<{
    originalBlocked: boolean
    replacedBlocked: boolean | null
    originalError?: string
    replacedError?: string
  }> => {
    const originalResult = await sendDanmaku(original, roomId, csrfToken)
    let replacedResult: { success: boolean; error?: string } | null = null
    if (!originalResult.success) {
      await new Promise(r => setTimeout(r, 2000))
      replacedResult = await sendDanmaku(replaced, roomId, csrfToken)
    }
    return {
      originalBlocked: !originalResult.success,
      replacedBlocked: replacedResult ? !replacedResult.success : null,
      originalError: originalResult.error,
      replacedError: replacedResult?.error,
    }
  }

  const logTestResult = (
    result: {
      originalBlocked: boolean
      replacedBlocked: boolean | null
      originalError?: string
      replacedError?: string
    },
    replacedKeyword: string
  ): number => {
    if (result.originalBlocked) {
      appendLog(`  ✅ 原词被屏蔽 (错误: ${result.originalError})，测试替换词: ${replacedKeyword}`)
      if (result.replacedBlocked) {
        appendLog(`  ❌ 替换词也被屏蔽 (错误: ${result.replacedError})`)
      } else {
        appendLog('  ✅ 替换词未被屏蔽')
      }
      return 1
    }
    appendLog('  ⚠️ 原词未被屏蔽，请考虑提交贡献词条')
    return 0
  }

  const testRemote = async () => {
    if (
      !confirm(
        '即将测试当前直播间的云端替换词，请避免在当前直播间正在直播时进行测试，否则可能会给主播造成困扰，是否继续？'
      )
    )
      return
    testingRemote.value = true
    try {
      const roomId = await ensureRoomId()
      const csrfToken = getCsrfToken()
      if (!csrfToken) {
        appendLog('❌ 未找到登录信息，请先登录 Bilibili')
        return
      }
      const rk = remoteKeywords.value
      const globalKw = Object.entries(rk?.global?.keywords ?? {})
        .filter(([f]) => f)
        .map(([from, to]) => ({ from, to }))
      const rid = cachedRoomId.value
      const roomKw =
        rid !== null
          ? Object.entries(rk?.rooms?.find(r => String(r.room) === String(rid))?.keywords ?? {})
              .filter(([f]) => f)
              .map(([from, to]) => ({ from, to }))
          : []
      const total = globalKw.length + roomKw.length
      if (total === 0) {
        appendLog('⚠️ 没有云端替换词可供测试，请先同步云端规则')
        return
      }
      appendLog(`🔵 开始测试云端替换词 ${total} 个（全局 ${globalKw.length} + 房间 ${roomKw.length}）`)
      let tested = 0
      let totalBlocked = 0

      if (globalKw.length > 0) {
        appendLog(`\n📡 测试云端全局替换词 (${globalKw.length} 个)`)
        let blockedCount = 0
        for (const { from, to } of globalKw) {
          tested++
          appendLog(`[${tested}/${total}] 测试: ${from}`)
          const result = await testKeywordPair(from, to, roomId, csrfToken)
          const b = logTestResult(result, to)
          blockedCount += b
          totalBlocked += b
          if (tested < total) await new Promise(r => setTimeout(r, 2000))
        }
        appendLog(`📡 全局替换词测试完成：${blockedCount}/${globalKw.length} 个原词被屏蔽`)
      }

      if (roomKw.length > 0) {
        appendLog(`\n🏠 测试云端房间专属替换词 (${roomKw.length} 个)`)
        let blockedCount = 0
        for (const { from, to } of roomKw) {
          tested++
          appendLog(`[${tested}/${total}] 测试: ${from}`)
          const result = await testKeywordPair(from, to, roomId, csrfToken)
          const b = logTestResult(result, to)
          blockedCount += b
          totalBlocked += b
          if (tested < total) await new Promise(r => setTimeout(r, 2000))
        }
        appendLog(`🏠 房间专属替换词测试完成：${blockedCount}/${roomKw.length} 个原词被屏蔽`)
      }

      appendLog(`\n🔵 云端测试完成！共测试 ${total} 个词，其中 ${totalBlocked} 个原词被屏蔽`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      appendLog(`🔴 测试出错：${msg}`)
    } finally {
      testingRemote.value = false
    }
  }

  const testLocal = async () => {
    if (!confirm('即将测试本地替换词，请避免在当前直播间正在直播时进行测试，否则可能会给主播造成困扰，是否继续？'))
      return
    testingLocal.value = true
    try {
      const roomId = await ensureRoomId()
      const csrfToken = getCsrfToken()
      if (!csrfToken) {
        appendLog('❌ 未找到登录信息，请先登录 Bilibili')
        return
      }
      const globalRules = localGlobalRules.value.filter(r => r.from)
      const rid = cachedRoomId.value
      const roomRules = rid !== null ? (localRoomRules.value[String(rid)] ?? []).filter(r => r.from) : []
      const total = globalRules.length + roomRules.length
      if (total === 0) {
        appendLog('⚠️ 没有本地替换词可供测试，请先添加本地替换规则')
        return
      }
      appendLog(`🔵 开始测试本地替换词 ${total} 个（全局 ${globalRules.length} + 当前房间 ${roomRules.length}）`)
      let tested = 0
      let totalBlocked = 0

      if (globalRules.length > 0) {
        appendLog(`\n📋 测试本地全局替换词 (${globalRules.length} 个)`)
        let blockedCount = 0
        for (const rule of globalRules) {
          tested++
          appendLog(`[${tested}/${total}] 测试: ${rule.from}`)
          const result = await testKeywordPair(rule.from ?? '', rule.to ?? '', roomId, csrfToken)
          const b = logTestResult(result, rule.to ?? '')
          blockedCount += b
          totalBlocked += b
          if (tested < total) await new Promise(r => setTimeout(r, 2000))
        }
        appendLog(`📋 本地全局替换词测试完成：${blockedCount}/${globalRules.length} 个原词被屏蔽`)
      }

      if (roomRules.length > 0) {
        appendLog(`\n🏠 测试本地房间替换词 (${roomRules.length} 个)`)
        let blockedCount = 0
        for (const rule of roomRules) {
          tested++
          appendLog(`[${tested}/${total}] 测试: ${rule.from}`)
          const result = await testKeywordPair(rule.from ?? '', rule.to ?? '', roomId, csrfToken)
          const b = logTestResult(result, rule.to ?? '')
          blockedCount += b
          totalBlocked += b
          if (tested < total) await new Promise(r => setTimeout(r, 2000))
        }
        appendLog(`🏠 本地房间替换词测试完成：${blockedCount}/${roomRules.length} 个原词被屏蔽`)
      }

      appendLog(`\n🔵 本地测试完成！共测试 ${total} 个词，其中 ${totalBlocked} 个原词被屏蔽`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      appendLog(`🔴 测试出错：${msg}`)
    } finally {
      testingLocal.value = false
    }
  }

  const addGlobalRule = () => {
    if (!globalReplaceFrom.value) {
      appendLog('⚠️ 替换前的内容不能为空')
      return
    }
    localGlobalRules.value = [...localGlobalRules.value, { from: globalReplaceFrom.value, to: globalReplaceTo.value }]
    globalReplaceFrom.value = ''
    globalReplaceTo.value = ''
  }

  const removeGlobalRule = (index: number) => {
    const next = [...localGlobalRules.value]
    next.splice(index, 1)
    localGlobalRules.value = next
  }

  const addRoomRule = () => {
    const rid = editingRoomId.value
    if (!rid) {
      appendLog('⚠️ 请先选择一个直播间')
      return
    }
    if (!roomReplaceFrom.value) {
      appendLog('⚠️ 替换前的内容不能为空')
      return
    }
    const all = { ...localRoomRules.value }
    const existing = all[rid] ?? []
    all[rid] = [...existing, { from: roomReplaceFrom.value, to: roomReplaceTo.value }]
    localRoomRules.value = all
    roomReplaceFrom.value = ''
    roomReplaceTo.value = ''
  }

  const removeRoomRule = (index: number) => {
    const rid = editingRoomId.value
    if (!rid) return
    const all = { ...localRoomRules.value }
    const existing = [...(all[rid] ?? [])]
    existing.splice(index, 1)
    if (existing.length === 0) {
      delete all[rid]
    } else {
      all[rid] = existing
    }
    localRoomRules.value = all
  }

  const addRoom = () => {
    const rid = newRoomId.value.trim()
    if (!rid) return
    if (knownRoomIds.includes(rid)) {
      editingRoomId.value = rid
      newRoomId.value = ''
      return
    }
    const all = { ...localRoomRules.value }
    all[rid] = all[rid] ?? []
    localRoomRules.value = all
    editingRoomId.value = rid
    newRoomId.value = ''
  }

  const deleteRoom = (rid: string) => {
    const all = { ...localRoomRules.value }
    delete all[rid]
    localRoomRules.value = all
    if (editingRoomId.value === rid) {
      editingRoomId.value = cachedRoomId.value !== null ? String(cachedRoomId.value) : ''
    }
  }

  const didInit = useRef(false)
  useEffect(() => {
    if (didInit.current) return
    didInit.current = true
    // Skip fetches while the cloud layer is off; the interval re-checks each tick.
    if (remoteRulesEnabled.value && remoteRulesStale()) void syncRemote()
    const timer = setInterval(() => {
      if (remoteRulesEnabled.value) void syncRemote()
    }, SYNC_INTERVAL)
    return () => clearInterval(timer)
  }, [])

  // cachedRoomId resolves lazily (may be null at mount); adopt it unless the user picked one.
  useEffect(() => {
    if (editingRoomId.value) return
    const rid = cachedRoomId.value
    if (rid !== null) {
      editingRoomId.value = String(rid)
    }
  }, [editingRoomId.value, cachedRoomId.value])

  const globalRules = localGlobalRules.value
  const knownRoomIds = Object.keys(localRoomRules.value)
  const currentRoomStr = cachedRoomId.value !== null ? String(cachedRoomId.value) : null
  if (currentRoomStr && !knownRoomIds.includes(currentRoomStr)) {
    knownRoomIds.unshift(currentRoomStr)
  }
  const editingRules = editingRoomId.value ? (localRoomRules.value[editingRoomId.value] ?? []) : []

  const blacklistEntries = Object.entries(autoBlendUserBlacklist.value).sort(([uidA, unameA], [uidB, unameB]) =>
    (unameA || uidA).localeCompare(unameB || uidB, 'zh-Hans-CN')
  )

  const removeFromBlacklist = (uid: string) => {
    const next = { ...autoBlendUserBlacklist.value }
    const removedUname = next[uid]
    delete next[uid]
    autoBlendUserBlacklist.value = next
    appendLog(`🚲 已解除融入黑名单：${removedUname || uid}`)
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
    const clearInputs = () => {
      userBlacklistInput.value = ''
      userBlacklistUnameInput.value = ''
    }
    if (Object.hasOwn(autoBlendUserBlacklist.value, uid)) {
      // Let a manual nickname relabel an existing (often bare) entry.
      if (uname && uname !== autoBlendUserBlacklist.value[uid]) {
        autoBlendUserBlacklist.value = { ...autoBlendUserBlacklist.value, [uid]: uname }
        appendLog(`🚲 已更新融入黑名单昵称：${display}`)
      } else {
        appendLog(`🚲 已在融入黑名单：${display}`)
      }
      clearInputs()
      return
    }
    autoBlendUserBlacklist.value = { ...autoBlendUserBlacklist.value, [uid]: uname }
    appendLog(`🚲 已加入融入黑名单：${display}`)
    clearInputs()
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
      messageBlacklistInput.value = ''
      return
    }
    autoBlendMessageBlacklist.value = { ...autoBlendMessageBlacklist.value, [text]: 1 }
    appendLog(`🚲 已加入融入消息黑名单${isRegexEntry(text) ? '（正则）' : ''}：${text}`)
    messageBlacklistInput.value = ''
  }

  const removeFromMessageBlacklist = (text: string) => {
    const next = { ...autoBlendMessageBlacklist.value }
    delete next[text]
    autoBlendMessageBlacklist.value = next
    appendLog(`🚲 已解除融入消息黑名单：${text}`)
  }

  const clearMessageBlacklist = () => {
    if (!confirm(`确定清空 ${messageBlacklistEntries.length} 条黑名单消息？`)) return
    autoBlendMessageBlacklist.value = {}
    appendLog('🚲 已清空融入消息黑名单')
  }

  const importFileInputRef = useRef<HTMLInputElement>(null)
  // Separate input keeps the notes-only import handler single-purpose.
  const importNotesInputRef = useRef<HTMLInputElement>(null)

  const handleExport = () => {
    try {
      const count = exportSettings()
      appendLog(`💾 已导出 ${count} 项设置`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      appendLog(`❌ 导出设置失败：${msg}`)
    }
  }

  const handleImportClick = () => {
    importFileInputRef.current?.click()
  }

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text()
      const parsed = parseSettingsFile(text)
      const count = Object.keys(parsed.data).length
      const exportedAt = parsed.exportedAt ? formatDateTime(parsed.exportedAt) : '未知时间'
      // Confirm after parsing: show real counts and let an unparsable file fail fast.
      const ok = confirm(
        `即将导入 ${count} 项设置（导出于 ${exportedAt}）。\n\n此操作将覆盖当前所有设置且无法撤销，导入完成后页面会自动刷新，是否继续？`
      )
      if (!ok) return
      applySettingsFile(parsed)
      // gmSignal caches initial values at module load; reload before any write-back clobbers the import.
      location.reload()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      alert(`导入设置失败：${msg}`)
      appendLog(`❌ 导入设置失败：${msg}`)
    }
  }

  // Notes use their own JSON file so sharing doesn't leak other settings (LLM keys, etc.).
  const handleNotesExport = () => {
    try {
      const count = exportUserNotes()
      if (count === 0) {
        appendLog('📝 暂无备注可导出（已生成空文件）')
      } else {
        appendLog(`📝 已导出 ${count} 条用户备注`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      appendLog(`❌ 导出备注失败：${msg}`)
    }
  }

  const handleNotesImportClick = () => {
    importNotesInputRef.current?.click()
  }

  const handleNotesImportFile = async (file: File) => {
    try {
      const text = await file.text()
      const parsed = parseUserNotesFile(text)
      const count = Object.keys(parsed.notes).length
      const exportedAt = parsed.exportedAt ? formatDateTime(parsed.exportedAt) : '未知时间'
      const existing = Object.keys(userNotes.value).length
      // `confirm` has only two buttons, so stage it: first confirm import, then pick mode.
      const ok = confirm(
        `即将导入备注文件\n\n文件包含 ${count} 条备注（导出于 ${exportedAt}），本地现有 ${existing} 条。\n\n点击「确定」继续选择导入方式。`
      )
      if (!ok) return
      let mode: UserNotesImportMode = 'merge'
      if (existing > 0) {
        // 确定 = additive merge (safe default), 取消 = destructive overwrite.
        const merge = confirm(
          `请选择导入方式：\n\n确定 = 合并（同 UID 取较新版本，本地独有备注会保留）\n取消 = 覆盖（删除现有 ${existing} 条本地备注，仅保留文件中的备注）`
        )
        mode = merge ? 'merge' : 'replace'
      }
      const result = applyUserNotesFile(parsed, mode)
      const summary =
        mode === 'replace'
          ? `覆盖完成：导入 ${result.added} 条，删除 ${result.removed} 条`
          : `合并完成：新增 ${result.added} 条，更新 ${result.updated} 条，跳过 ${result.skipped} 条（本地更新）`
      appendLog(`📝 ${summary}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      alert(`导入备注失败：${msg}`)
      appendLog(`❌ 导入备注失败：${msg}`)
    }
  }

  const remoteStatus = remoteRulesStatus(syncing.value, syncError.value)

  return (
    <Accordion>
      {/* 功能切换: top-level feature switches; pinned to top as the most global controls. */}
      <AccordionItem
        open={settingsFeaturesOpen.value}
        onOpenChange={v => {
          settingsFeaturesOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>功能切换</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <div class='flex flex-col gap-2'>
            <Checkbox
              id='danmakuDirectMode'
              checked={danmakuDirectMode.value}
              onInput={e => {
                danmakuDirectMode.value = e.currentTarget.checked
              }}
              label='+1模式（在聊天消息旁显示偷弹幕和+1按钮）'
            />
            <div class='flex pl-5'>
              <Checkbox
                id='danmakuDirectConfirm'
                checked={danmakuDirectConfirm.value}
                disabled={!danmakuDirectMode.value}
                onInput={e => {
                  danmakuDirectConfirm.value = e.currentTarget.checked
                }}
                label='+1弹幕发送前需确认（防误触）'
              />
            </div>
            <div class='flex pl-5'>
              <Checkbox
                id='danmakuDirectAlwaysShow'
                checked={danmakuDirectAlwaysShow.value}
                disabled={!danmakuDirectMode.value}
                onInput={e => {
                  danmakuDirectAlwaysShow.value = e.currentTarget.checked
                }}
                label='总是显示偷/+1按钮'
              />
            </div>
            <Checkbox
              id='forceScrollDanmaku'
              checked={forceScrollDanmaku.value}
              onInput={e => {
                forceScrollDanmaku.value = e.currentTarget.checked
              }}
              label='脚本载入时强制配置弹幕位置为滚动方向'
            />
            <Checkbox
              id='selfDanmakuBorder'
              checked={selfDanmakuBorder.value}
              onInput={e => {
                selfDanmakuBorder.value = e.currentTarget.checked
              }}
              label='为自己发送的弹幕显示边框（收到服务器回显后绘制）'
            />
            <Checkbox
              id='optimizeLayout'
              checked={optimizeLayout.value}
              onInput={e => {
                optimizeLayout.value = e.currentTarget.checked
              }}
              label='优化布局'
            />
            <Checkbox
              id='hideUidWatermark'
              checked={hideUidWatermark.value}
              onInput={e => {
                hideUidWatermark.value = e.currentTarget.checked
              }}
              label='隐藏UID标记水印'
            />
            <Checkbox
              id='floatingInputEnabled'
              checked={floatingInputEnabled.value}
              onInput={e => {
                floatingInputEnabled.value = e.currentTarget.checked
              }}
              label='开启悬浮弹幕输入框'
            />
            <Checkbox
              id='forceCstTime'
              checked={forceCstTime.value}
              onInput={e => {
                forceCstTime.value = e.currentTarget.checked
              }}
              label='强制使用中国标准时间（GMT+8）'
            />
          </div>

          <Separator className='my-3' />

          <div class={HEADING_CLASS}>LAPLACE Chat 控制台</div>
          <div class={HINT_CLASS}>
            开启后，可在 LAPLACE Chat
            控制台醒目留言的菜单中点击「作为弹幕发送」，由本浏览器中已打开该直播间的页面以当前账号发出（用【】包裹，超长自动分段）。登录信息不会离开浏览器
          </div>
          <Checkbox
            id='laplaceChatRelayEnabled'
            checked={laplaceChatRelayEnabled.value}
            onInput={e => {
              laplaceChatRelayEnabled.value = e.currentTarget.checked
            }}
            label='允许控制台通过本脚本发送弹幕'
          />

          <Separator className='my-3' />

          <div class={HEADING_CLASS}>主播额外信息</div>
          <div class={HINT_CLASS}>
            在右下角状态栏中直接显示当前主播的额外信息，点击可查看详情。数据来自 LAPLACE Live!
            的公开聚合接口，按需启用所需类目，未启用的类目不会发起任何请求
          </div>
          <div class='flex flex-col gap-1'>
            <Checkbox
              id='infoFertilityEnabled'
              checked={infoFertilityEnabled.value}
              onInput={e => {
                infoFertilityEnabled.value = e.currentTarget.checked
              }}
              label='显示魔法期'
            />
            <Checkbox
              id='infoGuildEnabled'
              checked={infoGuildEnabled.value}
              onInput={e => {
                infoGuildEnabled.value = e.currentTarget.checked
              }}
              label='显示公会信息'
            />
            <Checkbox
              id='infoMcnEnabled'
              checked={infoMcnEnabled.value}
              onInput={e => {
                infoMcnEnabled.value = e.currentTarget.checked
              }}
              label='显示 MCN 信息'
            />
          </div>
        </AccordionContent>
      </AccordionItem>

      {/* 替换规则: grouped to show the layered fallback (cloud < global < room). */}
      <AccordionItem
        open={settingsRulesOpen.value}
        onOpenChange={v => {
          settingsRulesOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>替换规则</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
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
                // On re-enable, pull fresh rules if the cache is stale.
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
              <Button variant='outline' size='sm' disabled={testingRemote.value} onClick={() => void testRemote()}>
                {testingRemote.value ? '测试中…' : '测试云端词库'}
              </Button>
              <span style={{ color: remoteStatus.color }}>{remoteStatus.text}</span>
            </div>
          </div>

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <div class={ROW_CLASS}>
              <div class='font-bold'>本地全局规则</div>
              <Button variant='outline' size='sm' disabled={testingLocal.value} onClick={() => void testLocal()}>
                {testingLocal.value ? '测试中…' : '测试本地词库'}
              </Button>
            </div>
            <div class={HINT_CLASS}>适用于所有直播间，优先级高于云端规则</div>
            <ScrollArea className='mb-2 max-h-40'>
              {globalRules.length === 0 ? (
                <div class={EMPTY_CLASS}>暂无全局替换规则，请在下方添加</div>
              ) : (
                globalRules.map((rule, i) => (
                  <div key={i} class={LIST_ROW_CLASS}>
                    <span class={LIST_ROW_TEXT}>
                      {rule.from ?? '(空)'} → {rule.to ?? '(空)'}
                    </span>
                    <Button variant='ghost' size='sm' className={DELETE_BTN_CLASS} onClick={() => removeGlobalRule(i)}>
                      删除
                    </Button>
                  </div>
                ))
              )}
            </ScrollArea>
            <div class={ADD_ROW_CLASS}>
              <Input
                placeholder='替换前'
                className={FILL_INPUT_CLASS}
                value={globalReplaceFrom.value}
                onInput={e => {
                  globalReplaceFrom.value = e.currentTarget.value
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault()
                    addGlobalRule()
                  }
                }}
              />
              <span>→</span>
              <Input
                placeholder='替换后'
                className={FILL_INPUT_CLASS}
                value={globalReplaceTo.value}
                onInput={e => {
                  globalReplaceTo.value = e.currentTarget.value
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault()
                    addGlobalRule()
                  }
                }}
              />
              <Button variant='outline' size='sm' onClick={addGlobalRule}>
                添加
              </Button>
            </div>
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
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.isComposing) {
                      e.preventDefault()
                      addRoom()
                    }
                  }}
                />
                <Button variant='outline' size='sm' onClick={addRoom}>
                  添加房间
                </Button>
              </div>
              {editingRoomId.value && editingRoomId.value !== currentRoomStr && (
                <Button
                  variant='ghost'
                  size='sm'
                  className={DELETE_BTN_CLASS}
                  onClick={() => deleteRoom(editingRoomId.value)}
                >
                  删除此房间
                </Button>
              )}
            </div>

            {editingRoomId.value ? (
              <>
                <ScrollArea className='mb-2 max-h-40'>
                  {editingRules.length === 0 ? (
                    <div class={EMPTY_CLASS}>暂无此房间的替换规则，请在下方添加</div>
                  ) : (
                    editingRules.map((rule, i) => (
                      <div key={i} class={LIST_ROW_CLASS}>
                        <span class={LIST_ROW_TEXT}>
                          {rule.from ?? '(空)'} → {rule.to ?? '(空)'}
                        </span>
                        <Button
                          variant='ghost'
                          size='sm'
                          className={DELETE_BTN_CLASS}
                          onClick={() => removeRoomRule(i)}
                        >
                          删除
                        </Button>
                      </div>
                    ))
                  )}
                </ScrollArea>
                <div class={ADD_ROW_CLASS}>
                  <Input
                    placeholder='替换前'
                    className={FILL_INPUT_CLASS}
                    value={roomReplaceFrom.value}
                    onInput={e => {
                      roomReplaceFrom.value = e.currentTarget.value
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.isComposing) {
                        e.preventDefault()
                        addRoomRule()
                      }
                    }}
                  />
                  <span>→</span>
                  <Input
                    placeholder='替换后'
                    className={FILL_INPUT_CLASS}
                    value={roomReplaceTo.value}
                    onInput={e => {
                      roomReplaceTo.value = e.currentTarget.value
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.isComposing) {
                        e.preventDefault()
                        addRoomRule()
                      }
                    }}
                  />
                  <Button variant='outline' size='sm' onClick={addRoomRule}>
                    添加
                  </Button>
                </div>
              </>
            ) : (
              <div class={EMPTY_CLASS}>请选择或添加一个直播间</div>
            )}
          </div>

          <Separator />

          <InvisibleCharSettings />
        </AccordionContent>
      </AccordionItem>

      {/* 自动融入黑名单: user-level + message-level auto-blend filters. */}
      <AccordionItem
        open={settingsBlacklistOpen.value}
        onOpenChange={v => {
          settingsBlacklistOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>自动融入黑名单</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <div class={SUB_SECTION_CLASS}>
            <div class={HEADING_CLASS}>
              观众黑名单
              {blacklistEntries.length > 0 && <span class='font-normal text-ga6'> ({blacklistEntries.length})</span>}
            </div>
            <div class={HINT_CLASS}>
              名单中的用户发送的弹幕不会计入「自动融入」统计。在弹幕框点击用户名可将该用户加入 /
              移出名单，或在下方手动输入 UID（可选填昵称）添加。
            </div>
            <ScrollArea className='mb-2 max-h-50'>
              {blacklistEntries.length === 0 ? (
                <div class={EMPTY_CLASS}>暂无黑名单用户</div>
              ) : (
                blacklistEntries.map(([uid, uname]) => (
                  <div key={uid} class={LIST_ROW_CLASS}>
                    <span class='flex flex-1 items-baseline gap-2 break-all'>
                      <a href={`https://space.bilibili.com/${uid}`} target='_blank' rel='noopener' class={LINK_CLASS}>
                        {uname || '(无昵称)'}
                      </a>
                      <span class='font-mono text-[11px] text-ga6'>{uid}</span>
                    </span>
                    <Button
                      variant='ghost'
                      size='sm'
                      className={DELETE_BTN_CLASS}
                      onClick={() => removeFromBlacklist(uid)}
                    >
                      移出
                    </Button>
                  </div>
                ))
              )}
            </ScrollArea>
            <div class={ADD_ROW_CLASS}>
              <Input
                placeholder='UID，如 2763'
                inputMode='numeric'
                className={FILL_INPUT_CLASS}
                value={userBlacklistInput.value}
                onInput={e => {
                  userBlacklistInput.value = e.currentTarget.value
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault()
                    addToUserBlacklist()
                  }
                }}
              />
              <Input
                placeholder='昵称（可选）'
                className={FILL_INPUT_CLASS}
                value={userBlacklistUnameInput.value}
                onInput={e => {
                  userBlacklistUnameInput.value = e.currentTarget.value
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault()
                    addToUserBlacklist()
                  }
                }}
              />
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
            <div class={HEADING_CLASS}>
              消息黑名单
              {messageBlacklistEntries.length > 0 && (
                <span class='font-normal text-ga6'> ({messageBlacklistEntries.length})</span>
              )}
            </div>
            <div class={HINT_CLASS}>
              与名单中弹幕完全一致的消息不会计入「自动融入」统计（精确匹配）。用 <code>/正则/</code>{' '}
              包裹则按正则匹配弹幕中任意位置，如 <code>/口.*交/i</code> 可拦截「口交」「口灰泽满交」等变体（
              <code>i</code> 表示忽略大小写）。在弹幕框点击弹幕可将该消息加入 / 移出名单，或在下方手动添加。
            </div>
            <ScrollArea className='mb-2 max-h-50'>
              {messageBlacklistEntries.length === 0 ? (
                <div class={EMPTY_CLASS}>暂无黑名单消息</div>
              ) : (
                messageBlacklistEntries.map(text => (
                  <div key={text} class={LIST_ROW_CLASS}>
                    <span class={LIST_ROW_TEXT}>{text}</span>
                    {isRegexEntry(text) && <span class='shrink-0 font-mono text-sm text-brand'>正则</span>}
                    <Button
                      variant='ghost'
                      size='sm'
                      className={DELETE_BTN_CLASS}
                      onClick={() => removeFromMessageBlacklist(text)}
                    >
                      移出
                    </Button>
                  </div>
                ))
              )}
            </ScrollArea>
            <div class={ADD_ROW_CLASS}>
              <Input
                placeholder='精确匹配，或 /正则/i'
                className={FILL_INPUT_CLASS}
                value={messageBlacklistInput.value}
                onInput={e => {
                  messageBlacklistInput.value = e.currentTarget.value
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault()
                    addToMessageBlacklist()
                  }
                }}
              />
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
        </AccordionContent>
      </AccordionItem>

      {/* LLM: API / model config + per-feature prompts. */}
      <AccordionItem
        open={settingsLlmOpen.value}
        onOpenChange={v => {
          settingsLlmOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>LLM 大语言模型</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <LlmProviderSettings />

          <Separator />

          <div class={SUB_SECTION_CLASS}>
            <div class={HEADING_CLASS}>LLM 提示词</div>
            <div class={HINT_CLASS}>
              全局提示词会自动拼接到每个功能特定提示词的前面，作为所有 LLM
              调用的统一前缀（例如设定角色、风格规范、安全约束等）。每条提示词的第一行会作为列表中的预览名称，列表中选中的那条会被使用。可以为同一个范围保存多条提示词在不同场景间切换。
            </div>

            {/* Global subsection pinned to top: its prompt applies to every feature below. */}
            <div class='mb-3'>
              <Label htmlFor='llmPromptGlobal' className='mb-1 block font-bold'>
                全局提示词
              </Label>
              <div class='mb-1 text-ga6'>
                会拼接到下方每个功能提示词的前面。常用于设置统一的角色、语气、安全规则等。留空则只发送对应功能的提示词
              </div>
              <PromptManager
                selectId='llmPromptGlobal'
                prompts={llmPromptsGlobal.value}
                activeIndex={llmActivePromptGlobal.value}
                onPromptsChange={v => {
                  llmPromptsGlobal.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptGlobal.value = v
                }}
                placeholder='例如：你是一个哔哩哔哩弹幕助手，回复需保持简短、自然、避免敏感词，并不要使用表情符号…'
              />
            </div>

            <Separator className='mb-3' />

            <div class='mb-3'>
              <Label htmlFor='llmPromptNormalSend' className='mb-1 block font-bold'>
                常规发送
              </Label>
              <div class='mb-1 text-ga6'>用于常规发送 / +1 / 偷弹幕等手动发送动作的 LLM 改写</div>
              <PromptManager
                selectId='llmPromptNormalSend'
                prompts={llmPromptsNormalSend.value}
                activeIndex={llmActivePromptNormalSend.value}
                onPromptsChange={v => {
                  llmPromptsNormalSend.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptNormalSend.value = v
                }}
                placeholder='例如：用最少的改动，略微修改原文内容，保证原文意思不变'
              />
            </div>

            <div class='mb-3'>
              <Label htmlFor='llmPromptAutoBlend' className='mb-1 block font-bold'>
                自动融入
              </Label>
              <div class='mb-1 text-ga6'>用于「自动融入」检测到趋势后调用 LLM 生成跟随弹幕的提示词</div>
              <PromptManager
                selectId='llmPromptAutoBlend'
                prompts={llmPromptsAutoBlend.value}
                activeIndex={llmActivePromptAutoBlend.value}
                onPromptsChange={v => {
                  llmPromptsAutoBlend.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptAutoBlend.value = v
                }}
                placeholder='例如：你是一个龟龟暖男，把所有输入内容改写成暖男弹幕'
              />
            </div>

            <div class='mb-3'>
              <Label htmlFor='llmPromptAutoSend' className='mb-1 block font-bold'>
                独轮车
              </Label>
              <div class='mb-1 text-ga6'>用于独轮车自动发送时，让 LLM 在每轮发送前对模板进行改写</div>
              <PromptManager
                selectId='llmPromptAutoSend'
                prompts={llmPromptsAutoSend.value}
                activeIndex={llmActivePromptAutoSend.value}
                onPromptsChange={v => {
                  llmPromptsAutoSend.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptAutoSend.value = v
                }}
                placeholder='例如：你是一个猫娘，所有弹幕最后都要加「喵～」'
              />
            </div>

            <div class='mb-3'>
              <Label htmlFor='llmPromptAiChat' className='mb-1 block font-bold'>
                AI 融入
              </Label>
              <div class='mb-1 text-ga6'>
                用于「发送 → AI 融入」根据观众弹幕的上下文（及可选的语音转录）生成模拟观众弹幕的角色设定与生成规则
              </div>
              <PromptManager
                selectId='llmPromptAiChat'
                prompts={llmPromptsAiChat.value}
                activeIndex={llmActivePromptAiChat.value}
                onPromptsChange={v => {
                  llmPromptsAiChat.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptAiChat.value = v
                }}
                placeholder='例如：你是一位幽默的成年观众，喜欢用简短中文吐槽…'
              />
            </div>

            <div>
              <Label htmlFor='llmPromptKanchi' className='mb-1 block font-bold'>
                感知忍術
              </Label>
              <div class='mb-1 text-ga6'>
                用于「忍者 → 感知忍術」：分身跟随前用 LLM 改写主控发出的弹幕，不再照抄原文（表情不改写）
              </div>
              <PromptManager
                selectId='llmPromptKanchi'
                prompts={llmPromptsKanchi.value}
                activeIndex={llmActivePromptKanchi.value}
                onPromptsChange={v => {
                  llmPromptsKanchi.value = v
                }}
                onActiveIndexChange={v => {
                  llmActivePromptKanchi.value = v
                }}
                placeholder='例如：用自己的话换个说法表达同样的意思，不要照抄原文'
              />
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>

      <DecisionModelSettings />

      <VisionSettings />

      <AccordionItem
        open={settingsAutoSeekOpen.value}
        onOpenChange={v => {
          settingsAutoSeekOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>播放器追帧</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <div class={HINT_CLASS}>
            自动微调播放速度以追上直播实时位置，减少观看延迟。事件驱动（无定时轮询），同时支持视频和仅音频模式。
          </div>
          <div class='flex flex-col gap-2'>
            <Checkbox
              id='autoQualityEnabled'
              checked={autoQualityEnabled.value}
              onInput={e => {
                autoQualityEnabled.value = e.currentTarget.checked
              }}
              label='进入直播间时自动切换到最高画质'
            />
            <Checkbox
              id='autoSeekEnabled'
              checked={autoSeekEnabled.value}
              onInput={e => {
                autoSeekEnabled.value = e.currentTarget.checked
              }}
              label='启用自动追帧'
            />
            <Checkbox
              id='autoSeekWhenHidden'
              checked={autoSeekWhenHidden.value}
              disabled={!autoSeekEnabled.value}
              onInput={e => {
                autoSeekWhenHidden.value = e.currentTarget.checked
              }}
              label='页面在后台时继续追帧'
            />
            <Checkbox
              id='autoSeekAvoidPops'
              checked={autoSeekAvoidPops.value}
              disabled={!autoSeekEnabled.value}
              onInput={e => {
                autoSeekAvoidPops.value = e.currentTarget.checked
              }}
              label={`减少变速杂音（不追帧时以 ${IDLE_SLOW_RATE}× 播放）`}
            />
            <div class='flex items-center gap-1'>
              <Label htmlFor='autoSeekBufferThreshold'>目标延迟</Label>
              <Input
                id='autoSeekBufferThreshold'
                type='number'
                min={String(MIN_STABLE_THRESHOLD)}
                max='10'
                step='0.1'
                className='w-20'
                // Bind the string draft, not the float signal, so "1." keeps its dot.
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
                  // Clamp out-of-range / unparsable input, then re-sync the draft from the canonical value.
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
        </AccordionContent>
      </AccordionItem>

      <AccordionItem
        open={settingsLogOpen.value}
        onOpenChange={v => {
          settingsLogOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>日志设置</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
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
                let v = parseInt(e.currentTarget.value, 10)
                if (Number.isNaN(v) || v < 1) v = 1
                else if (v > 1000) v = 1000
                maxLogLines.value = v
              }}
            />
            <span class='text-ga6'>(1-1000)</span>
          </div>
        </AccordionContent>
      </AccordionItem>

      <AccordionItem
        open={settingsUserNotesOpen.value}
        onOpenChange={v => {
          settingsUserNotesOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>用户备注</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <div class={HINT_CLASS}>
            为 UID 添加本地备注，点击右下角状态栏中的备注即可查看与编辑。当前 UID
            存在备注时，状态栏会直接显示备注的第一行。备注仅保存在本地，可单独导入导出便于分享或备份
          </div>
          <div class='mb-2 text-ga6'>本地已保存 {Object.keys(userNotes.value).length} 条备注</div>
          <div class={ROW_CLASS}>
            <Button variant='outline' size='sm' onClick={handleNotesExport}>
              导出备注
            </Button>
            <Button variant='outline' size='sm' onClick={handleNotesImportClick}>
              导入备注
            </Button>
            <input
              ref={importNotesInputRef}
              type='file'
              accept='application/json,.json'
              class='hidden'
              onChange={e => {
                const input = e.currentTarget
                const file = input.files?.[0]
                input.value = ''
                if (file) void handleNotesImportFile(file)
              }}
            />
          </div>
        </AccordionContent>
      </AccordionItem>

      <AccordionItem
        open={settingsImportExportOpen.value}
        onOpenChange={v => {
          settingsImportExportOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>导入 / 导出设置</AccordionTrigger>
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          <div class={HINT_CLASS}>
            导出当前所有设置（包括替换规则、自动融入黑名单等）为 JSON 文件。导入会覆盖当前所有设置。
          </div>
          <div class={ROW_CLASS}>
            <Button variant='outline' size='sm' onClick={handleExport}>
              导出设置
            </Button>
            <Button variant='outline' size='sm' onClick={handleImportClick}>
              导入设置
            </Button>
            {/* Reset .value after each pick so re-selecting the same file still fires onChange. */}
            <input
              ref={importFileInputRef}
              type='file'
              accept='application/json,.json'
              class='hidden'
              onChange={e => {
                const input = e.currentTarget
                const file = input.files?.[0]
                input.value = ''
                if (file) void handleImportFile(file)
              }}
            />
          </div>
        </AccordionContent>
      </AccordionItem>

      <AccordionItem
        open={settingsDebugOpen.value}
        onOpenChange={v => {
          settingsDebugOpen.value = v
        }}
        className={ACCORDION_ITEM_CLASS}
      >
        <AccordionTrigger>调试</AccordionTrigger>
        {/* Closed <details> and hidden tabs stay mounted; render only while visible so the readout stops polling. */}
        <AccordionContent className={ACCORDION_CONTENT_CLASS}>
          {settingsDebugOpen.value && dialogOpen.value && activeTab.value === 'settings' && <LiveMessageDebug />}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
