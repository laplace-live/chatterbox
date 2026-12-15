import { PromptPicker } from './prompt-picker'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'

export interface PromptManagerProps {
  /** All prompt drafts the user has authored for one feature. */
  prompts: string[]
  /** Index into `prompts` of the draft that's currently editable / used. */
  activeIndex: number
  /** Push a new prompts array (after add / remove / edit). */
  onPromptsChange: (next: string[]) => void
  /** Push a new active-index value (after add / remove / picker change). */
  onActiveIndexChange: (next: number) => void
  /** Placeholder shown inside the textarea when the draft is empty. */
  placeholder: string
  /** Element id forwarded to the picker so an external `<Label htmlFor>` can wire up. */
  selectId?: string
}

/** Per-feature LLM prompt editor; typing into an empty list creates the first draft, and deleting may empty the list. */
export function PromptManager({
  prompts,
  activeIndex,
  onPromptsChange,
  onActiveIndexChange,
  placeholder,
  selectId,
}: PromptManagerProps) {
  // Clamp for rendering only — a write-back would be a render-time signal write; 新增 re-anchors the index naturally.
  const safeIndex = Math.min(Math.max(0, activeIndex), prompts.length - 1)

  const updateActivePrompt = (text: string) => {
    if (prompts.length === 0) {
      onPromptsChange([text])
      onActiveIndexChange(0)
      return
    }
    const next = [...prompts]
    next[safeIndex] = text
    onPromptsChange(next)
  }

  const addPrompt = () => {
    const next = [...prompts, '']
    onPromptsChange(next)
    onActiveIndexChange(next.length - 1)
  }

  const removeCurrent = () => {
    if (prompts.length === 0) return
    const next = [...prompts]
    next.splice(safeIndex, 1)
    onPromptsChange(next)
    // Deleting the tail selects the new last draft instead of stepping past the end.
    onActiveIndexChange(Math.max(0, Math.min(safeIndex, next.length - 1)))
  }

  return (
    <>
      <div class='mb-2 flex flex-wrap items-center gap-1'>
        <PromptPicker
          id={selectId}
          className='min-w-40 flex-1 truncate'
          prompts={prompts}
          activeIndex={activeIndex}
          onActiveIndexChange={onActiveIndexChange}
          emptyText='暂无提示词，请点击「新增」添加'
        />
        <Button variant='outline' size='sm' onClick={addPrompt}>
          新增
        </Button>
        <Button variant='outline' size='sm' disabled={prompts.length === 0} onClick={removeCurrent}>
          删除当前
        </Button>
      </div>

      <Textarea
        value={prompts[safeIndex] ?? ''}
        onInput={e => updateActivePrompt(e.currentTarget.value)}
        placeholder={placeholder}
        className='h-25'
      />
    </>
  )
}
