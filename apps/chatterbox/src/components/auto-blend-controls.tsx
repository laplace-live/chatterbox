import type { Signal } from '@preact/signals'
import { cn } from 'cn'

import { autoBlendStatus, CANDIDATE_LIMIT, decisionPending } from '../lib/auto-blend'
import { autoBlendDecisionEnabled, describeDecisionGap, settingsDecisionOpen } from '../lib/decision-settings'
import { isLlmReady } from '../lib/llm-tasks'
import {
  activeTab,
  autoBlendAvoidRepeat,
  autoBlendAvoidRepeatCount,
  autoBlendCooldownAuto,
  autoBlendCooldownSec,
  autoBlendEnabled,
  autoBlendMinOccurrences,
  autoBlendPanelOpen,
  autoBlendRandomDrop,
  autoBlendRandomDropPercent,
  autoBlendUniqueUsers,
  autoBlendUseReplacements,
  autoBlendWindowSec,
  autoBlendYolo,
  llmActivePromptAutoBlend,
  llmPromptsAutoBlend,
  persistAutoBlendState,
} from '../lib/store'
import { DecisionPresetSelect } from './decision-preset-select'
import { persistRoomStateCheckbox, yoloControls } from './send-panel-controls'
import { AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'

/** Number field bound to `setting`, clamping input into `[min, max]`. */
function NumberInput({
  setting,
  min,
  max,
  disabled,
}: {
  setting: Signal<number>
  min: number
  max?: number
  disabled?: boolean
}) {
  return (
    <Input
      type='number'
      autocomplete='off'
      min={String(min)}
      max={max !== undefined ? String(max) : undefined}
      className='w-14'
      value={setting.value}
      disabled={disabled}
      onInput={e => {
        let v = parseInt(e.currentTarget.value, 10)
        if (Number.isNaN(v) || v < min) v = min
        if (max !== undefined && v > max) v = max
        setting.value = v
      }}
    />
  )
}

/** Live 融入候选 leaderboard plus chat-velocity / cooldown readout; a candidate must hit BOTH 人/条 thresholds to trigger. */
function AutoBlendStatus() {
  const { candidates, cooldownRemainingSec, chatsPerMinute, cooldownEffectiveSec } = autoBlendStatus.value
  const userThreshold = autoBlendUniqueUsers.value
  const countThreshold = autoBlendMinOccurrences.value
  const auto = autoBlendCooldownAuto.value

  return (
    <div class='my-2 flex flex-col gap-1 rounded-sm bg-ga1 px-2 py-1.5'>
      <div class='flex items-center justify-between gap-2 text-ga6'>
        <span class='shrink-0'>候选 (前 {CANDIDATE_LIMIT})</span>
        <span class='min-w-0 truncate text-right'>
          <span>弹幕 {chatsPerMinute} 条/分</span>
          {cooldownRemainingSec > 0 ? (
            <>
              <span> · </span>
              <span class='text-brand'>冷却中 {cooldownRemainingSec} 秒</span>
            </>
          ) : (
            // Show the would-be cooldown only when auto is on; the manual value is already in the input above.
            auto && (
              <>
                <span> · </span>
                <span>冷却 {cooldownEffectiveSec} 秒</span>
              </>
            )
          )}
        </span>
      </div>
      {candidates.length === 0 ? (
        <div class='text-ga6'>{cooldownRemainingSec > 0 ? '冷却中，暂停统计' : '暂无统计'}</div>
      ) : (
        candidates.map((entry, i) => (
          <div key={entry.text} class='flex items-center gap-2 leading-tight'>
            <span class='w-3 shrink-0 text-right text-ga6'>{i + 1}</span>
            <span class='min-w-0 flex-1 truncate'>{entry.text}</span>
            <span class='shrink-0 font-mono text-[11px] text-ga6'>
              <span class={entry.uniqueUsers >= userThreshold ? 'text-brand' : ''}>
                {entry.uniqueUsers}/{userThreshold}
              </span>
              <span> 人 </span>
              <span class={entry.totalCount >= countThreshold ? 'text-brand' : ''}>
                {entry.totalCount}/{countThreshold}
              </span>
              <span> 条</span>
            </span>
          </div>
        ))
      )}
    </div>
  )
}

export function AutoBlendControls() {
  const toggleEnabled = () => {
    autoBlendEnabled.value = !autoBlendEnabled.value
  }

  const llmReady = isLlmReady('autoBlend')
  const decisionGap = autoBlendDecisionEnabled.value ? describeDecisionGap() : null

  return (
    <AccordionItem
      open={autoBlendPanelOpen.value}
      onOpenChange={v => {
        autoBlendPanelOpen.value = v
      }}
    >
      {/* Independent markers: 🟣 = blend detector running, ⚡️ = YOLO polish active; both can be on at once. */}
      <AccordionTrigger>
        自动融入{autoBlendEnabled.value ? ' 🟣' : ''}
        {autoBlendYolo.value ? ' ⚡️' : ''}
      </AccordionTrigger>
      <AccordionContent>
        <div class='my-2 flex items-center gap-1'>
          <Button variant={autoBlendEnabled.value ? 'destructive' : 'default'} size='sm' onClick={toggleEnabled}>
            {autoBlendEnabled.value ? '停止融入' : '开始融入'}
          </Button>
          {yoloControls(
            autoBlendYolo,
            llmReady,
            llmPromptsAutoBlend,
            llmActivePromptAutoBlend,
            '切换 YOLO 使用的自动融入提示词'
          )}
        </div>

        <div
          class={cn(
            'my-2 flex flex-wrap items-center gap-x-2 gap-y-1',
            // Dim at group level: the NumberInputs style themselves explicitly and won't inherit otherwise.
            !autoBlendEnabled.value && 'text-ga4'
          )}
        >
          <Label className='inline-flex items-center gap-1'>
            触发：
            <NumberInput setting={autoBlendUniqueUsers} min={1} />
          </Label>
          <Label className='inline-flex items-center gap-1'>
            人在
            <NumberInput setting={autoBlendWindowSec} min={3} />
          </Label>
          <Label className='inline-flex items-center gap-1'>
            秒内重复
            <NumberInput setting={autoBlendMinOccurrences} min={autoBlendUniqueUsers.value} />次
          </Label>

          <Label className='inline-flex items-center gap-1'>
            自动融入冷却
            <NumberInput setting={autoBlendCooldownSec} min={4} disabled={autoBlendCooldownAuto.value} />秒
          </Label>
        </div>

        <div class='my-2 flex flex-wrap gap-2'>
          <Checkbox id='autoBlendUseReplacements' bind={autoBlendUseReplacements} label='应用替换规则' />
          <Checkbox id='autoBlendCooldownAuto' bind={autoBlendCooldownAuto} label='自动冷却（按弹幕速率）' />
          <Checkbox
            id='autoBlendAvoidRepeat'
            bind={autoBlendAvoidRepeat}
            label={
              <span class='inline-flex items-center gap-1'>
                不重复最近
                <NumberInput
                  setting={autoBlendAvoidRepeatCount}
                  min={1}
                  max={50}
                  disabled={!autoBlendAvoidRepeat.value}
                />
                次自动发送
              </span>
            }
          />
          <Checkbox
            id='autoBlendRandomDrop'
            bind={autoBlendRandomDrop}
            label={
              <span class='inline-flex items-center gap-1'>
                <NumberInput
                  setting={autoBlendRandomDropPercent}
                  min={1}
                  max={100}
                  disabled={!autoBlendRandomDrop.value}
                />
                % 的概率丢弃命中弹幕
              </span>
            }
          />
          {persistRoomStateCheckbox('persistAutoBlendState', persistAutoBlendState, '保持当前直播间自动融入开关状态')}
        </div>

        <div class='my-2 flex flex-col gap-2'>
          <Checkbox id='autoBlendDecisionEnabled' label='决策模型判断是否发送' bind={autoBlendDecisionEnabled} />
          {autoBlendDecisionEnabled.value && (
            <>
              <div class='flex flex-wrap items-center gap-2'>
                <DecisionPresetSelect label='判断预设' />
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => {
                    settingsDecisionOpen.value = true
                    activeTab.value = 'settings'
                  }}
                >
                  配置决策模型
                </Button>
              </div>
              <div class='text-ga6'>
                达到触发条件后，将候选弹幕与近期上下文交给所选服务商判断；判断失败或超时会跳过本条弹幕。
              </div>
              {decisionGap && <div class='text-[red]'>{decisionGap}</div>}
              {decisionPending.value && <div class='text-brand'>决策模型判断中…</div>}
            </>
          )}
        </div>

        {autoBlendEnabled.value && <AutoBlendStatus />}
      </AccordionContent>
    </AccordionItem>
  )
}
