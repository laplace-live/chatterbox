import { getGraphemes, trimText } from '../lib/utils'
import { Combobox } from './ui/combobox'

export interface PromptPickerProps {
  /** All prompt drafts to choose from. */
  prompts: string[]
  /** Index of the currently active draft. */
  activeIndex: number
  /** Notify parent when the user picks a different draft. */
  onActiveIndexChange: (idx: number) => void

  /** Forwarded to the Combobox trigger for `<Label htmlFor>` wiring. */
  id?: string
  /** Forwarded to the underlying Combobox. */
  className?: string
  /** Native HTML title (tooltip). Useful when there's no visible label. */
  title?: string

  /** Cap on each option's first-line preview length; defaults to 24 via `getPromptPreview`. */
  previewGraphemes?: number

  /** Trigger placeholder when `prompts` is empty. Defaults to `(空)`. */
  emptyText?: string
}

/** First line of a prompt draft, cut with an ellipsis past `maxGraphemes`; `(空)` keeps an empty draft pickable. */
function getPromptPreview(prompt: string, maxGraphemes = 24): string {
  const firstLine = (prompt.split('\n')[0] ?? '').trim()
  if (!firstLine) return '(空)'
  return getGraphemes(firstLine).length > maxGraphemes ? `${trimText(firstLine, maxGraphemes)[0]}…` : firstLine
}

/** Dropdown picking the active draft of a prompt list; an empty list renders disabled rather than null so layout doesn't reflow. */
export function PromptPicker({
  prompts,
  activeIndex,
  onActiveIndexChange,
  id,
  className,
  title,
  previewGraphemes,
  emptyText = '(空)',
}: PromptPickerProps) {
  const isEmpty = prompts.length === 0
  // Clamp for render only — writing back here would re-enter during commit.
  const safeIndex = Math.min(Math.max(0, activeIndex), prompts.length - 1)

  return (
    <Combobox
      id={id}
      className={className}
      title={title}
      disabled={isEmpty}
      // Empty value falls back to `placeholder` instead of echoing a stale index.
      value={isEmpty ? '' : String(safeIndex)}
      options={prompts.map((p, i) => ({
        value: String(i),
        // Numeric prefix gives a stable handle even when previews look similar.
        label: `${i + 1}: ${getPromptPreview(p, previewGraphemes)}`,
      }))}
      onChange={v => {
        const idx = parseInt(v, 10)
        if (!Number.isNaN(idx)) onActiveIndexChange(idx)
      }}
      placeholder={emptyText}
    />
  )
}
