import { IconCheck, IconCircleFilled, IconExternalLink } from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren, VNode } from 'preact'
import { cloneElement, createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'

import type { PopoverAlign } from '../../lib/popover-position'

import { moveListFocus } from '../../lib/list-focus'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { Separator } from './separator'

/** Closes the menu after an item runs. */
const CloseMenu = createContext<() => void>(() => {})

const ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)'

export interface DropdownMenuProps {
  /** The button that opens the menu. */
  trigger: VNode<{ onClick?: (e: MouseEvent) => void }>
  /** Accessible name of the menu. */
  label: string
  children: ComponentChildren
}

/** An end-aligned {@link Popover} holding a {@link DropdownMenuContent}. */
export function DropdownMenu({ trigger, label, children }: DropdownMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLSpanElement>(null)

  const close = () => {
    setOpen(false)
    triggerRef.current?.querySelector('button')?.focus()
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <span ref={triggerRef} class='contents'>
          {cloneElement(trigger, { 'aria-haspopup': 'menu', 'aria-expanded': open })}
        </span>
      </PopoverTrigger>
      <DropdownMenuContent label={label} align='end' onClose={close}>
        {children}
      </DropdownMenuContent>
    </Popover>
  )
}

export interface DropdownMenuContentProps {
  /** Accessible name of the menu. */
  label: string
  align?: PopoverAlign
  /** Runs after an item or Escape; closes the {@link Popover} and returns focus to what opened it. */
  onClose: () => void
  className?: string
  children: ComponentChildren
}

/** The menu inside a {@link Popover}: arrow keys move between items, and running one calls `onClose`. */
export function DropdownMenuContent({ label, align, onClose, className, children }: DropdownMenuContentProps) {
  return (
    <PopoverContent align={align} className={cn('min-w-32 p-1 text-[13px]', className)}>
      <CloseMenu.Provider value={onClose}>
        <MenuList label={label}>{children}</MenuList>
      </CloseMenu.Provider>
    </PopoverContent>
  )
}

/** Mounts with the open menu, so its first item takes focus and arrow keys work straight away. */
function MenuList({ label, children }: { label: string; children: ComponentChildren }) {
  const close = useContext(CloseMenu)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => listRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus(), [])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Closes only this menu, not a popover it was opened from.
      e.stopPropagation()
      // Mid-composition, Escape only cancels the IME's candidates, e.g. in a note field.
      if (!e.isComposing) close()
    } else moveListFocus(e, listRef.current, ITEM_SELECTOR)
  }

  return (
    // Focusable so a click on its plain text keeps focus, and so Escape, in this menu.
    <div
      ref={listRef}
      role='menu'
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      class='flex flex-col outline-none select-none'
    >
      {children}
    </div>
  )
}

const ITEM_CLASS = cn(
  'box-border flex w-full items-center gap-2 px-2 py-1',
  'rounded border-none bg-transparent text-left leading-tight whitespace-nowrap text-inherit',
  'cursor-pointer outline-none hover:bg-ga1s focus-visible:bg-ga1s',
  'disabled:cursor-not-allowed disabled:opacity-50'
)

/** Runs `action`, then closes the menu. */
function useMenuAction(action: () => void): () => void {
  const close = useContext(CloseMenu)
  return () => {
    action()
    close()
  }
}

/** The leading slot every item keeps so labels line up; it holds an icon or a checked item's mark. */
function ItemSlot({ children }: { children?: ComponentChildren }) {
  return <span class='flex size-3.5 shrink-0 items-center justify-center'>{children}</span>
}

export interface DropdownMenuItemProps {
  onSelect: () => void
  /** A 14px icon. */
  icon?: ComponentChildren
  disabled?: boolean
  children: ComponentChildren
}

export function DropdownMenuItem({ onSelect, icon, disabled, children }: DropdownMenuItemProps) {
  const select = useMenuAction(onSelect)
  return (
    <button type='button' role='menuitem' disabled={disabled} class={ITEM_CLASS} onClick={select}>
      <ItemSlot>{icon}</ItemSlot>
      {children}
    </button>
  )
}

export interface DropdownMenuLinkItemProps {
  href: string
  children: ComponentChildren
}

/** An item that opens `href` in a new tab. */
export function DropdownMenuLinkItem({ href, children }: DropdownMenuLinkItemProps) {
  const close = useContext(CloseMenu)
  return (
    <a
      role='menuitem'
      href={href}
      target='_blank'
      rel='noopener'
      class={cn(ITEM_CLASS, 'no-underline')}
      onClick={close}
    >
      <ItemSlot>
        <IconExternalLink size={14} aria-hidden='true' />
      </ItemSlot>
      {children}
    </a>
  )
}

export interface DropdownMenuCheckboxItemProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  children: ComponentChildren
}

export function DropdownMenuCheckboxItem({ checked, onCheckedChange, children }: DropdownMenuCheckboxItemProps) {
  const toggle = useMenuAction(() => onCheckedChange(!checked))
  return (
    <button type='button' role='menuitemcheckbox' aria-checked={!!checked} class={ITEM_CLASS} onClick={toggle}>
      <ItemSlot>{checked ? <IconCheck size={14} aria-hidden='true' /> : null}</ItemSlot>
      {children}
    </button>
  )
}

export interface DropdownMenuGroupProps {
  /** Heading above the items; also names the group for assistive tech. */
  label: string
  children: ComponentChildren
}

/** Related items under a small heading, laid out like LAPLACE Chat's menus. */
export function DropdownMenuGroup({ label, children }: DropdownMenuGroupProps) {
  return (
    <fieldset class='m-0 min-w-0 border-0 p-0'>
      <legend class='px-2 pt-1.5 pb-1 text-[11px] leading-none text-ga5'>{label}</legend>
      <DropdownMenuSeparator />
      {children}
    </fieldset>
  )
}

export interface DropdownMenuRadioItemProps {
  checked: boolean
  onSelect: () => void
  children: ComponentChildren
}

export function DropdownMenuRadioItem({ checked, onSelect, children }: DropdownMenuRadioItemProps) {
  const select = useMenuAction(onSelect)
  return (
    <button type='button' role='menuitemradio' aria-checked={!!checked} class={ITEM_CLASS} onClick={select}>
      <ItemSlot>{checked ? <IconCircleFilled size={7} aria-hidden='true' /> : null}</ItemSlot>
      {children}
    </button>
  )
}

export function DropdownMenuSeparator() {
  return <Separator className='my-1' />
}
