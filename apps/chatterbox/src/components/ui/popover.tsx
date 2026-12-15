import { cn } from 'cn'
import type { ComponentChildren, VNode } from 'preact'
import { cloneElement, createContext } from 'preact'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { computePopoverPosition, type PopoverAlign, type PopoverSide } from '../../lib/popover-position'
import { ScrollArea } from './scroll-area'

// shadcn-style compound popover. PopoverContent is `position: fixed` so it escapes the Configurator dialog's `overflow`
// clip (the dialog sets no transform/filter, so the viewport stays the containing block) yet inherits its CSS vars.

interface PopoverContextValue {
  open: boolean
  setOpen: (open: boolean) => void
  // Clicks anywhere inside it (trigger or content) count as inside.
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

/**
 * Clones its element child with an onClick that toggles the popover.
 * Gotcha: a function-component child that doesn't forward onClick swallows the toggle; use the controlled form instead.
 */
export function PopoverTrigger({ children }: { children: VNode<{ onClick?: () => void }> }) {
  const { open, setOpen } = usePopover()
  return cloneElement(children, { onClick: () => setOpen(!open) })
}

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

/** Fixed-positioned content shown while open; an outside mousedown or Escape closes it. */
export function PopoverContent({
  children,
  side = 'bottom',
  align = 'start',
  matchTriggerWidth,
  className,
}: PopoverContentProps) {
  const { open, setOpen, wrapperRef, anchor } = usePopover()
  const contentRef = useRef<HTMLDivElement>(null)
  // `null` until measured; the content renders hidden meanwhile (it must be in the DOM to measure) so it never flashes.
  const [placement, setPlacement] = useState<{ left: number; top: number; maxHeight: number; width?: number } | null>(
    null
  )

  // mousedown (not click) so a drag-select gesture doesn't swallow the close.
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      // composedPath() pierces shadow DOM; e.target is retargeted to the shadow host on a document listener.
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

  // Place before paint, then again on scroll (capture, so inner panels count), resize, and content, trigger or parent
  // resize: a sibling changing width (status bar) moves the trigger.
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
      // The wrapper is inline and the content out of flow, so its rect IS the trigger's rect.
      const t = (anchor ?? wrapper).getBoundingClientRect()
      const width = matchTriggerWidth ? t.width : undefined
      // offsetWidth/scrollHeight report the natural size, so the maxHeight cap never feeds back into the measure.
      const { left, top, maxHeight } = computePopoverPosition(
        t,
        { width: width ?? content.offsetWidth, height: content.scrollHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align }
      )
      setPlacement(prev =>
        prev?.left === left && prev.top === top && prev.maxHeight === maxHeight && prev.width === width
          ? prev
          : { left, top, maxHeight, width }
      )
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
              ...(placement.width !== undefined ? { width: `${placement.width}px` } : null),
            }
          : { visibility: 'hidden' }
      }
    >
      {children}
    </ScrollArea>
  )
}
