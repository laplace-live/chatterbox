export type PopoverSide = 'top' | 'bottom'
export type PopoverAlign = 'start' | 'center' | 'end'

interface Size {
  width: number
  height: number
}

/** Gap (px) between the trigger and the content. */
const GAP = 4
/** Room (px) kept from every viewport edge. */
const MARGIN = 8

/**
 * Pure geometry for floating content, in viewport coords. Flips to the opposite side when the preferred one is too
 * cramped, caps `maxHeight` to the chosen side's room (so it scrolls, not bleeds off-screen), and clamps horizontally
 * into the viewport margins; `side` is the one actually used.
 */
export function computePopoverPosition(
  trigger: Size & { top: number; left: number },
  content: Size,
  viewport: Size,
  opts: { side: PopoverSide; align: PopoverAlign }
): { left: number; top: number; maxHeight: number; side: PopoverSide } {
  const room = {
    top: trigger.top - MARGIN - GAP,
    bottom: viewport.height - (trigger.top + trigger.height) - MARGIN - GAP,
  }
  const other = opts.side === 'top' ? 'bottom' : 'top'
  const side = content.height > room[opts.side] && room[other] > room[opts.side] ? other : opts.side

  const maxHeight = Math.max(0, room[side])
  const height = Math.min(content.height, maxHeight)
  const top = side === 'top' ? trigger.top - GAP - height : trigger.top + trigger.height + GAP

  const left = {
    start: trigger.left,
    center: trigger.left + trigger.width / 2 - content.width / 2,
    end: trigger.left + trigger.width - content.width,
  }[opts.align]
  // Content wider than the viewport pins to the left margin.
  return { left: Math.max(MARGIN, Math.min(left, viewport.width - MARGIN - content.width)), top, maxHeight, side }
}
