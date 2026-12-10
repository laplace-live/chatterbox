import type { ComponentChildren, VNode } from 'preact'
import { cloneElement } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { computePopoverPosition, type PopoverAlign, type PopoverSide } from '../../lib/popover-position'

const OPEN_DELAY_MS = 300

interface TriggerProps {
  onPointerEnter?: (e: PointerEvent) => void
  onPointerLeave?: (e: PointerEvent) => void
  onFocus?: (e: FocusEvent) => void
  onBlur?: (e: FocusEvent) => void
  title?: string
}

export interface TooltipProps {
  /** Shown on hover or keyboard focus; rendered only while open. */
  content: ComponentChildren
  side?: PopoverSide
  align?: PopoverAlign
  /** An element that takes these props; it gets an empty `title` so no native tooltip, its own or an ancestor's, doubles up. */
  children: VNode<TriggerProps>
}

/** Whether the trigger moved, not just resized: new text moves one horizontal edge at most. */
function moved(from: DOMRect, to: DOMRect): boolean {
  // Scroll anchoring lands on whole pixels, so a row it holds still can drift by half of one.
  const apart = (a: number, b: number) => Math.abs(a - b) >= 1
  return apart(from.top, to.top) || (apart(from.left, to.left) && apart(from.right, to.right))
}

/**
 * A hover tooltip. It renders in the top layer, so no ancestor's overflow, mask, opacity or filter can clip,
 * dim or move it, and it hides once its trigger moves or the window resizes rather than following it.
 */
export function Tooltip({ content, side = 'top', align = 'center', children }: TooltipProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const show = (target: EventTarget | null, delay: number) => {
    clearTimeout(timer.current)
    if (target instanceof HTMLElement) timer.current = setTimeout(() => setAnchor(target), delay)
  }
  const hide = () => {
    clearTimeout(timer.current)
    setAnchor(null)
  }

  useEffect(() => () => clearTimeout(timer.current), [])

  useLayoutEffect(() => {
    const tip = tipRef.current
    if (!anchor || !tip) return
    tip.showPopover()
    const openedAt = anchor.getBoundingClientRect()
    const place = () => {
      const { left, top } = computePopoverPosition(
        anchor.getBoundingClientRect(),
        { width: tip.offsetWidth, height: tip.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align }
      )
      tip.style.left = `${left}px`
      tip.style.top = `${top}px`
    }
    place()
    // Either can change size while open, e.g. a ticking clock.
    const observer = new ResizeObserver(place)
    observer.observe(tip)
    observer.observe(anchor)
    // Watches the trigger, not scroll events: B站's chat list scrolls with every danmaku, and rows landing above a
    // trigger move it without one.
    let frame = requestAnimationFrame(function watch() {
      if (moved(openedAt, anchor.getBoundingClientRect())) hide()
      else frame = requestAnimationFrame(watch)
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide()
    }
    window.addEventListener('resize', hide)
    document.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', hide)
      document.removeEventListener('keydown', onKey)
    }
  }, [anchor, side, align])

  const { onPointerEnter, onPointerLeave, onFocus, onBlur } = children.props
  const trigger = cloneElement(children, {
    title: '',
    onPointerEnter: (e: PointerEvent) => {
      onPointerEnter?.(e)
      if (e.pointerType === 'mouse') show(e.currentTarget, OPEN_DELAY_MS)
    },
    onPointerLeave: (e: PointerEvent) => {
      onPointerLeave?.(e)
      hide()
    },
    onFocus: (e: FocusEvent) => {
      onFocus?.(e)
      if (e.currentTarget instanceof Element && e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 0)
    },
    onBlur: (e: FocusEvent) => {
      onBlur?.(e)
      hide()
    },
  })

  return (
    <>
      {trigger}
      {anchor && (
        <div
          ref={tipRef}
          popover='manual'
          role='tooltip'
          class='pointer-events-none fixed inset-auto m-0 rounded border-none bg-bg1 px-2 py-1.5 text-[13px] text-inherit shadow-md ring ring-ga6/30'
        >
          {content}
        </div>
      )}
    </>
  )
}
