import { IconCheck } from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren, VNode } from 'preact'
import { cloneElement, createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'

import { moveListFocus } from '../../lib/list-focus'
import { Popover, type PopoverAlign, PopoverContent, PopoverTrigger } from './popover'

/** Closes the menu after an item runs. */
const CloseMenu = createContext<() => void>(() => {})

const ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)'

export interface DropdownMenuProps {
  /** The button that opens the menu. */
  trigger: VNode<{ onClick?: (e: MouseEvent) => void }>
  /** Accessible name of the menu. */
  label: string
  align?: PopoverAlign
  children: ComponentChildren
}

/** A {@link Popover} holding a list of actions: arrow keys move between items, and running one closes the menu. */
export function DropdownMenu({ trigger, label, align = 'end', children }: DropdownMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Focus the first item on open so arrow keys work straight away.
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus()
  }, [open])

  const close = () => {
    setOpen(false)
    triggerRef.current?.querySelector('button')?.focus()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
    else moveListFocus(e, listRef.current, ITEM_SELECTOR)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <span ref={triggerRef} class='contents'>
          {cloneElement(trigger, { 'aria-haspopup': 'menu', 'aria-expanded': open })}
        </span>
      </PopoverTrigger>
      <PopoverContent align={align} className='min-w-32 p-1 text-[13px]'>
        <CloseMenu.Provider value={close}>
          <div ref={listRef} role='menu' aria-label={label} onKeyDown={onKeyDown} class='flex flex-col select-none'>
            {children}
          </div>
        </CloseMenu.Provider>
      </PopoverContent>
    </Popover>
  )
}

const ITEM_CLASS = cn(
  'box-border flex w-full items-center gap-2 px-2 py-1',
  'rounded border-none bg-transparent text-left leading-tight whitespace-nowrap text-inherit',
  'cursor-pointer outline-none hover:bg-ga1s focus-visible:bg-ga1s',
  'disabled:cursor-not-allowed disabled:opacity-50'
)

export interface DropdownMenuItemProps {
  onSelect: () => void
  disabled?: boolean
  children: ComponentChildren
}

export function DropdownMenuItem({ onSelect, disabled, children }: DropdownMenuItemProps) {
  const close = useContext(CloseMenu)
  return (
    <button
      type='button'
      role='menuitem'
      disabled={disabled}
      class={ITEM_CLASS}
      onClick={() => {
        onSelect()
        close()
      }}
    >
      {/* The check slot of checkbox items, so labels line up. */}
      <span class='size-3.5 shrink-0' />
      {children}
    </button>
  )
}

function CheckSlot({ checked }: { checked: boolean }) {
  return (
    <span class='flex size-3.5 shrink-0 items-center justify-center'>
      {checked && <IconCheck size={14} aria-hidden='true' />}
    </span>
  )
}

export function DropdownMenuSeparator() {
  return <hr class='my-1 border-0 border-t border-ga2' />
}

export interface DropdownMenuCheckboxItemProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  children: ComponentChildren
}

export function DropdownMenuCheckboxItem({ checked, onCheckedChange, children }: DropdownMenuCheckboxItemProps) {
  const close = useContext(CloseMenu)
  return (
    <button
      type='button'
      role='menuitemcheckbox'
      aria-checked={checked}
      class={ITEM_CLASS}
      onClick={() => {
        onCheckedChange(!checked)
        close()
      }}
    >
      <CheckSlot checked={checked} />
      {children}
    </button>
  )
}

export interface DropdownMenuRadioItemProps {
  checked: boolean
  onSelect: () => void
  children: ComponentChildren
}

export function DropdownMenuRadioItem({ checked, onSelect, children }: DropdownMenuRadioItemProps) {
  const close = useContext(CloseMenu)
  return (
    <button
      type='button'
      role='menuitemradio'
      aria-checked={checked}
      class={ITEM_CLASS}
      onClick={() => {
        onSelect()
        close()
      }}
    >
      <CheckSlot checked={checked} />
      {children}
    </button>
  )
}
