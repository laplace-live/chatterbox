import type { Signal } from '@preact/signals'

import { isLlmApiConfigured } from '../lib/llm-tasks'
import { cachedRoomId } from '../lib/store'
import { PromptPicker } from './prompt-picker'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'

// Render helpers rather than components, so the calling panel keeps tracking (and re-rendering on) these signals.

/** YOLO toggle plus a picker hot-swapping the feature's active prompt; authoring lives in Settings. */
export function yoloControls(
  yolo: Signal<boolean>,
  llmReady: boolean,
  prompts: Signal<string[]>,
  activePrompt: Signal<number>,
  pickerTitle: string
) {
  return (
    <>
      <Button
        variant={yolo.value ? 'default' : 'outline'}
        size='sm'
        disabled={!llmReady}
        onClick={() => {
          yolo.value = !yolo.value
        }}
      >
        YOLO
      </Button>
      {/* Shown even when the active draft is empty (not ready), so the user can recover by switching drafts. */}
      {isLlmApiConfigured() && prompts.value.length > 0 && (
        <PromptPicker
          className='min-w-10 truncate'
          title={pickerTitle}
          prompts={prompts.value}
          activeIndex={activePrompt.value}
          onActiveIndexChange={v => {
            activePrompt.value = v
          }}
          previewGraphemes={16}
        />
      )}
    </>
  )
}

/** Checkbox over a per-room run-state map, keyed by the current room; disabled until the room id resolves. */
export function persistRoomStateCheckbox(id: string, state: Signal<Record<string, boolean>>, label: string) {
  return (
    <Checkbox
      id={id}
      disabled={cachedRoomId.value === null}
      checked={cachedRoomId.value !== null && !!state.value[String(cachedRoomId.value)]}
      onInput={e => {
        const roomId = cachedRoomId.value
        if (roomId === null) return
        state.value = { ...state.value, [String(roomId)]: e.currentTarget.checked }
      }}
      label={label}
    />
  )
}
