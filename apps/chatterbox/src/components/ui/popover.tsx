import { cn } from 'cn'
import type { ComponentChildren, VNode } from 'preact'
import { cloneElement, createContext, isValidElement } from 'preact'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import {
  computePopoverPosition,
  type PopoverAlign,
  type PopoverPlacement,
  type PopoverSide,
} from '../../lib/popover-position'
import { ScrollArea } from './scroll-area'

// shadcn-style compound popover. PopoverContent is `position: fixed` (not
// absolute) so it escapes the Configurator dialog's `overflow` clip near the
// dialog's edges; the dialog sets no transform/filter so the viewport stays
// the containing block. It still inherits the dialog's CSS vars via the DOM tree.

interface PopoverContextValue {
  open: boolean
  setOpen: (open: boolean) => void
  // Bounds for outside-click detection: a click anywhere inside (trigger OR
  // content) counts as "inside" and stays open.
  wrapperRef: { current: HTMLDivElement | null }
  anchor: HTMLElement | null
}

const PopoverContext = createContext<PopoverContextValue | null>(null)

function usePopover(): PopoverContextValue {
  const ctx = useContext(PopoverContext)
  if (!ctx) throw new Error('Popover.* must be used inside <Popover>')
  return ctx
}

export interface PopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * Place the content by this element instead of the trigger, for one inside an ancestor whose mask, opacity or
   * filter would otherwise clip or move it. Clicks on it count as inside; the popover closes once it leaves the DOM.
   */
  anchor?: HTMLElement | null
  children: ComponentChildren
  className?: string
}

export function Popover({ open, onOpenChange, anchor = null, className, children }: PopoverProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  return (
    <PopoverContext.Provider value={{ open, setOpen: onOpenChange, wrapperRef, anchor }}>
      <div ref={wrapperRef} class={cn('relative inline-flex', className)}>
        {children}
      </div>
    </PopoverContext.Provider>
  )
}

// Clones its element child to inject a toggle onClick; any existing onClick is
// preserved and runs first.

export interface PopoverTriggerProps {
  children: VNode<{ onClick?: (e: MouseEvent) => void }>
}

export function PopoverTrigger({ children }: PopoverTriggerProps) {
  const { open, setOpen } = usePopover()
  if (!isValidElement(children)) return children

  const originalOnClick = children.props.onClick

  // Gotcha: function-component children that don't forward onClick silently
  // swallow the toggle; for those use the controlled form instead.
  return cloneElement(children, {
    onClick: (e: MouseEvent) => {
      if (typeof originalOnClick === 'function') originalOnClick(e)
      setOpen(!open)
    },
  })
}

// Fixed-positioned content shown when `open`. Outside-click (mousedown) and Escape close it.

export type { PopoverAlign, PopoverSide }

export interface PopoverContentProps {
  children: ComponentChildren
  /** Which vertical edge of the trigger the popover sits beside. */
  side?: PopoverSide
  /** How the popover is aligned along the horizontal axis. */
  align?: PopoverAlign
  /** Stretch content to the trigger's measured width (select-style dropdowns). */
  matchTriggerWidth?: boolean
  className?: string
}

export function PopoverContent({
  children,
  side = 'bottom',
  align = 'start',
  matchTriggerWidth,
  className,
}: PopoverContentProps) {
  const { open, setOpen, wrapperRef, anchor } = usePopover()
  const contentRef = useRef<HTMLDivElement>(null)
  // `null` until the first measure pass; content renders hidden meanwhile
  // (must be in the DOM to measure) so it never flashes at the wrong spot.
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null)
  // px when `matchTriggerWidth`, else null; separate from `placement` to keep geometry width-agnostic.
  const [width, setWidth] = useState<number | null>(null)

  // mousedown (not click) so a drag-select gesture doesn't swallow the close.
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      // composedPath() pierces shadow DOM; e.target alone is retargeted to the
      // shadow host on a document listener and would misfire "outside".
      const wrapper = wrapperRef.current
      const path = e.composedPath()
      if (wrapper && !path.includes(wrapper) && !(anchor && path.includes(anchor))) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, anchor])

  // Measure and place the fixed box, re-running on scroll (capture phase so the
  // dialog's inner panel scroll counts too), resize, and content resize, plus
  // trigger/parent resize since a sibling changing width (status bar) moves the trigger.
  // useLayoutEffect so the first placement lands before paint.
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null)
      return
    }
    const reposition = () => {
      const wrapper = wrapperRef.current
      const content = contentRef.current
      if (!wrapper || !content) return
      if (anchor && !anchor.isConnected) {
        setOpen(false)
        return
      }
      // Wrapper is inline-block and content is out of flow, so its rect IS the trigger's rect.
      const t = (anchor ?? wrapper).getBoundingClientRect()
      // offsetWidth/scrollHeight report NATURAL size, so the maxHeight cap
      // below never feeds back into re-measuring.
      const contentWidth = matchTriggerWidth ? t.width : content.offsetWidth
      const next = computePopoverPosition(
        { top: t.top, left: t.left, width: t.width, height: t.height },
        { width: contentWidth, height: content.scrollHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align }
      )
      setPlacement(prev =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.maxHeight === next.maxHeight &&
        prev.side === next.side
          ? prev
          : next
      )
      setWidth(matchTriggerWidth ? t.width : null)
    }
    reposition()

    let raf = 0
    const schedule = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(reposition)
    }
    // An anchor can move with no event to hear, e.g. as rows are added above it, so follow it every frame.
    let followRaf = 0
    const follow = () => {
      reposition()
      followRaf = requestAnimationFrame(follow)
    }
    if (anchor) followRaf = requestAnimationFrame(follow)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    const observer = new ResizeObserver(schedule)
    if (contentRef.current) observer.observe(contentRef.current)
    const wrapper = wrapperRef.current
    if (wrapper) observer.observe(wrapper)
    if (wrapper?.parentElement) observer.observe(wrapper.parentElement)
    return () => {
      cancelAnimationFrame(raf)
      cancelAnimationFrame(followRaf)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      observer.disconnect()
    }
  }, [open, anchor, side, align, matchTriggerWidth])

  if (!open) return null

  return (
    <ScrollArea
      ref={contentRef}
      role='dialog'
      className={cn(
        // Fixed so the dialog's overflow can't clip us; overflow-x hidden preserves the rounded edge.
        'fixed z-50',
        'rounded ring ring-ga6/30',
        'bg-bg1',
        'shadow-md',
        'overflow-x-hidden',
        className
      )}
      style={
        placement
          ? {
              left: `${placement.left}px`,
              top: `${placement.top}px`,
              maxHeight: `${placement.maxHeight}px`,
              ...(width !== null ? { width: `${width}px` } : null),
            }
          : { visibility: 'hidden' }
      }
    >
      {children}
    </ScrollArea>
  )
}
