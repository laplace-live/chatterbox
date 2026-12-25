import { useSignal } from '@preact/signals'
import { IconCheck, IconChevronDown } from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { ScrollArea } from './scroll-area'
import { Separator } from './separator'

/** Minimal contract every Combobox option must satisfy; extend via the generic for `renderItem`. */
export interface ComboboxOption {
  /** Controlled id. Compared against `value` and emitted via `onChange`. */
  value: string
  /** Shown by default in the trigger and in option rows. Defaults to `value`. */
  label?: string
  /** Override the filter haystack; defaults to `value` joined with `label`. */
  searchText?: string
}

/** shadcn-style Combobox: filterable, keyboard-navigable popover list; generic over the option type. */
export interface ComboboxProps<O extends ComboboxOption = ComboboxOption> {
  value: string
  options: O[]
  onChange: (value: string) => void

  /** Trigger label when no value is selected. */
  placeholder?: string
  /** Filter input placeholder shown inside the popover. */
  searchPlaceholder?: string
  /** Empty-state message when the active filter has no matches. */
  emptyText?: string
  /** Empty-state message when there are no options at all (pre-fetch). */
  unloadedText?: string
  /** When `value` isn't in `options`, render a sentinel row using this label to surface a stale selection. */
  missingLabel?: (value: string) => string
  /** Custom rendering for each option row; defaults to a single-line `label ?? value`, bold when selected. */
  renderItem?: (option: O) => ComponentChildren
  /** Optional leading control rendered beside the option button so interactive controls stay outside `<button>`. */
  renderLeading?: (option: O, activate: () => void) => ComponentChildren

  disabled?: boolean
  className?: string
  /** Forwarded onto the trigger button so external <Label htmlFor> works. */
  id?: string
  /** Native HTML title (tooltip) forwarded onto the trigger button. */
  title?: string
}

export function Combobox<O extends ComboboxOption = ComboboxOption>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  searchPlaceholder = '搜索…',
  emptyText = '未找到匹配项',
  unloadedText,
  missingLabel,
  renderItem,
  renderLeading,
  disabled,
  className,
  id,
  title,
}: ComboboxProps<O>) {
  const open = useSignal(false)
  const query = useSignal('')
  // Index into the *filtered* list; re-anchored on open, clamped on filter changes.
  const highlight = useSignal(0)

  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const contentBoxRef = useRef<HTMLDivElement>(null)

  // `searchText` wins entirely; else the value, plus the label when it differs.
  const haystack = (o: O) =>
    (o.searchText ?? (o.label && o.label !== o.value ? `${o.value} ${o.label}` : o.value)).toLowerCase()

  // Empty query passes the full list so the popover doubles as a plain dropdown.
  const q = query.value.trim().toLowerCase()
  const filtered = q ? options.filter(o => haystack(o).includes(q)) : options

  const selectedOption = options.find(o => o.value === value)
  const showMissing = !!value && !selectedOption && !!missingLabel
  const triggerLabel = selectedOption?.label ?? value

  // Reset cursor on filter change so the highlight can't point at a now-unmatched row.
  useEffect(() => {
    highlight.value = 0
  }, [query.value])

  // Clamp highlight when the option set shrinks.
  useEffect(() => {
    if (highlight.value >= filtered.length) highlight.value = Math.max(filtered.length - 1, 0)
  }, [filtered.length])

  // On open: focus input, anchor highlight on the selected option. On close: clear filter.
  useEffect(() => {
    if (open.value) {
      inputRef.current?.focus()
      const idx = options.findIndex(o => o.value === value)
      highlight.value = Math.max(idx, 0)
    } else {
      query.value = ''
      highlight.value = 0
    }
  }, [open.value])

  // Keep the highlighted option visible; `block: 'nearest'` avoids jerking a row already in view.
  useEffect(() => {
    if (!open.value) return
    const item = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlight.value}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [highlight.value, open.value])

  // When leading controls are tabbable, close once keyboard focus leaves the popover.
  useEffect(() => {
    if (!open.value || !renderLeading) return
    const onFocusIn = (e: FocusEvent) => {
      const box = contentBoxRef.current
      if (box && !e.composedPath().includes(box)) open.value = false
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [open.value, Boolean(renderLeading)])

  const select = (v: string) => {
    onChange(v)
    open.value = false
  }

  const onTriggerKeyDown = (e: KeyboardEvent) => {
    // Enter/Space toggle via the native button click; only ArrowDown (no click) needs handling.
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      open.value = true
    }
  }

  const onInputKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (filtered.length > 0) {
        highlight.value = Math.min(highlight.value + 1, filtered.length - 1)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      highlight.value = Math.max(highlight.value - 1, 0)
    } else if (e.key === 'Home') {
      e.preventDefault()
      highlight.value = 0
    } else if (e.key === 'End') {
      e.preventDefault()
      if (filtered.length > 0) highlight.value = filtered.length - 1
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = filtered[highlight.value]
      if (item) select(item.value)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      open.value = false
    } else if (e.key === 'Tab') {
      // No preventDefault: let Tab move focus naturally; keep open on forward Tab when leading controls are tabbable.
      if (!renderLeading || e.shiftKey) open.value = false
    }
  }

  return (
    <Popover
      open={open.value}
      onOpenChange={v => {
        open.value = v
      }}
      // `block` overrides the Popover wrapper's default `inline-flex` to keep flex-1 sizing.
      className={cn('block min-w-0', className)}
    >
      <PopoverTrigger>
        <button
          type='button'
          id={id}
          title={title}
          disabled={disabled}
          onKeyDown={onTriggerKeyDown}
          aria-haspopup='listbox'
          aria-expanded={open.value}
          // Match Input's vertical metrics so it lines up with sibling inputs/buttons.
          class={cn(
            'box-border w-full',
            'flex items-center justify-between gap-1',
            'min-h-5 py-px pr-1 pl-1.5',
            'rounded border border-solid border-ga4',
            'bg-bg1 text-left leading-none text-inherit',
            'cursor-pointer disabled:cursor-not-allowed disabled:opacity-60',
            'transition outline-none',
            'focus:border-brand',
            open.value && 'border-brand'
          )}
        >
          <span class={cn('flex-1 truncate leading-tight', !value && 'text-ga5')}>{triggerLabel || placeholder}</span>
          {/* Explicit size: Tabler's defaults (24/2) are too chunky for a 20px-tall trigger. */}
          <IconChevronDown
            size={12}
            aria-hidden='true'
            class={cn('shrink-0 transition-transform', open.value && 'rotate-180')}
          />
        </button>
      </PopoverTrigger>

      {/* matchTriggerWidth stretches the dropdown to the trigger (content is position:fixed). */}
      <PopoverContent matchTriggerWidth>
        <div ref={contentBoxRef}>
          <div class='p-1'>
            <input
              ref={inputRef}
              type='text'
              placeholder={searchPlaceholder}
              value={query.value}
              onInput={e => {
                query.value = e.currentTarget.value
              }}
              onKeyDown={onInputKeyDown}
              class={cn(
                'box-border w-full',
                'px-1 py-px',
                'rounded border border-solid border-ga4',
                'bg-bg1 text-inherit',
                'min-h-5 leading-none outline-none',
                'focus:border-brand'
              )}
            />
          </div>

          <Separator />

          <ScrollArea ref={listRef} role='listbox' className='max-h-50'>
            {filtered.length === 0 && !showMissing ? (
              <div class='px-2 py-1 text-ga5'>{options.length === 0 ? (unloadedText ?? emptyText) : emptyText}</div>
            ) : (
              filtered.map((opt, i) => {
                const selected = opt.value === value
                const active = i === highlight.value
                const activate = () => {
                  highlight.value = i
                }
                const body = (
                  <>
                    {/* min-w-0 lets inner content wrap inside the flex row instead of forcing the button wider. */}
                    <div class='min-w-0 flex-1'>
                      {renderItem ? (
                        renderItem(opt)
                      ) : (
                        <span class={cn('block truncate', selected && 'font-bold')}>{opt.label ?? opt.value}</span>
                      )}
                    </div>
                    <IconCheck
                      size={12}
                      aria-hidden='true'
                      // invisible (not hidden) reserves the slot so rows don't shift as selection moves.
                      class={cn('mt-0.5 shrink-0', !selected && 'invisible')}
                    />
                  </>
                )
                if (renderLeading) {
                  return (
                    <div
                      key={opt.value}
                      data-idx={i}
                      class={cn(
                        'box-border flex w-full items-start gap-1.5 px-2 py-1 leading-tight',
                        active && 'bg-ga1s'
                      )}
                    >
                      <div class='mt-0.5 shrink-0'>{renderLeading(opt, activate)}</div>
                      <button
                        type='button'
                        role='option'
                        aria-selected={selected}
                        title={opt.label ?? opt.value}
                        onMouseEnter={activate}
                        onFocus={activate}
                        onClick={() => select(opt.value)}
                        class='flex min-w-0 flex-1 cursor-pointer items-start gap-2 border-none bg-transparent p-0 text-left leading-tight text-inherit'
                      >
                        {body}
                      </button>
                    </div>
                  )
                }
                return (
                  <button
                    key={opt.value}
                    type='button'
                    role='option'
                    aria-selected={selected}
                    data-idx={i}
                    title={opt.label ?? opt.value}
                    onMouseEnter={activate}
                    onClick={() => select(opt.value)}
                    class={cn(
                      'box-border w-full',
                      'flex items-start gap-2',
                      'px-2 py-1',
                      'border-none bg-transparent',
                      'text-left leading-tight text-inherit',
                      'cursor-pointer',
                      // Hover and keyboard share one `active` state so they never disagree.
                      active && 'bg-ga1s'
                    )}
                  >
                    {body}
                  </button>
                )
              })
            )}

            {showMissing && (
              <>
                {/* Static informational row; role='option' deliberately dropped so it's not announced as selectable. */}
                <Separator />
                <div
                  title={value}
                  class={cn(
                    'box-border w-full',
                    'flex items-start gap-2',
                    'px-2 py-1',
                    'text-left leading-tight text-ga6'
                  )}
                >
                  <span class='flex-1 break-all'>{missingLabel(value)}</span>
                  <IconCheck size={12} aria-hidden='true' class='mt-0.5 shrink-0' />
                </div>
              </>
            )}
          </ScrollArea>
        </div>
      </PopoverContent>
    </Popover>
  )
}
