import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

// Preact port of LAPLACE Chat's `lib/viewport-list` (its fork of react-viewport-list 7.1.2), vertical `items` mode
// with only the options the 礼物 tab uses.

const IS_TOUCH_DEVICE = 'ontouchstart' in window || navigator.maxTouchPoints > 0
const IS_OVERFLOW_ANCHOR_SUPPORTED = CSS.supports('overflow-anchor: auto')

// Max ms between full passes while idle; bounds staleness from layout changes the list can't see (e.g. images loading).
const IDLE_FULL_PASS_INTERVAL = 500

const clamp = (min: number, value: number, max: number) => Math.max(Math.min(value, max), min)

const getDiff = (value1: number, value2: number, step: number) => Math.ceil(Math.abs(value1 - value2) / step)

/** Walk sibling rows from `fromElement` until `compare` matches or `toElement` is reached. */
function findElement({
  fromElement,
  toElement,
  fromIndex,
  asc = true,
  compare,
}: {
  fromElement: Element
  toElement: Element
  fromIndex: number
  asc?: boolean
  compare: (element: Element, index: number) => boolean
}): [element: Element | null, index: number] {
  let index = fromIndex
  let element: Element | null = fromElement
  while (element && element !== toElement) {
    if (compare(element, index)) return [element, index]
    if (asc) {
      index++
      element = element.nextElementSibling
    } else {
      index--
      element = element.previousElementSibling
    }
  }
  return [null, -1]
}

/** Height of rows `from` to `to` (exclusive) at `step` each, corrected by cached heights' deviation from `itemSize`. */
function estimateSize(cache: readonly number[], from: number, to: number, itemSize: number, step: number): number {
  return cache.slice(from, to).reduce((sum, next) => sum + (next - itemSize), (to - from) * step)
}

function spacerStyle(size: number, marginTop = 0) {
  const px = `${Math.max(0, size)}px`
  return {
    padding: 0,
    margin: 0,
    border: 'none',
    visibility: 'hidden',
    overflowAnchor: 'none',
    minHeight: px,
    height: px,
    maxHeight: px,
    // Preact core leaves numbers unitless, so lengths carry their own `px`.
    marginTop: `${marginTop}px`,
  }
}

export interface ViewportListProps<T> {
  items: readonly T[]
  /** Renders one row; it must return exactly one keyed element, since rows are measured as DOM siblings. */
  children: (item: T) => ComponentChildren
  /** The scroll container the list sits in. */
  viewportRef: { current: HTMLElement | null }
  /** Rows rendered past each viewport edge, in estimated row heights. */
  overscan: number
  /** Stops polling layout, e.g. while hidden; the rendered rows, and so the scroll position, stay. */
  paused: boolean
}

/**
 * Virtualized list for rows of varying height: renders only the rows near the viewport between two spacers.
 * Polls layout every animation frame (cheaply while idle), so pause or unmount it while it is hidden.
 */
export function ViewportList<T>({ items, children, viewportRef, overscan, paused }: ViewportListProps<T>) {
  const maxIndex = items.length - 1
  // Row height and gap estimates, measured from the first rendered rows; 0 and -1 until then.
  const [[estimatedItemHeight, estimatedItemMargin], setItemDimensions] = useState<[number, number]>([0, -1])
  const itemHeightWithMargin = Math.max(0, estimatedItemHeight + estimatedItemMargin)
  const overscanSize = Math.max(0, Math.ceil(overscan * itemHeightWithMargin))
  const [indexes, setIndexes] = useState<[number, number]>([-1, -1])
  const anchorElementRef = useRef<Element | null>(null)
  const anchorIndexRef = useRef(-1)
  const topSpacerRef = useRef<HTMLDivElement>(null)
  const bottomSpacerRef = useRef<HTMLDivElement>(null)
  // Measured row heights by index, so spacers stay accurate far from the viewport.
  const cache = useRef<number[]>([]).current
  const marginTopRef = useRef(0)
  const dirtyRef = useRef(true)
  const lastScrollTopRef = useRef<number | null>(null)
  const lastClientSizeRef = useRef<number | null>(null)
  const lastFullPassTimeRef = useRef(0)

  // Clamped in place, as upstream does, so a range cut by a shrinking list stays cut when the list grows back.
  indexes[0] = clamp(0, indexes[0], maxIndex)
  indexes[1] = clamp(indexes[0], indexes[1], maxIndex)
  const [startIndex, endIndex] = indexes

  const topSpacerStyle = useMemo(
    () =>
      spacerStyle(estimateSize(cache, 0, startIndex, estimatedItemHeight, itemHeightWithMargin), marginTopRef.current),
    [cache, startIndex, itemHeightWithMargin, estimatedItemHeight]
  )
  const bottomSpacerStyle = useMemo(
    () => spacerStyle(estimateSize(cache, endIndex + 1, maxIndex + 1, estimatedItemHeight, itemHeightWithMargin)),
    [cache, endIndex, maxIndex, itemHeightWithMargin, estimatedItemHeight]
  )

  const mainFrameRef = useRef(() => {})

  // No deps: refreshes the frame callback with this render's indexes and estimates.
  useLayoutEffect(() => {
    dirtyRef.current = true
    mainFrameRef.current = () => {
      const viewport = viewportRef.current
      const topSpacer = topSpacerRef.current
      const bottomSpacer = bottomSpacerRef.current
      if (!viewport || !topSpacer || !bottomSpacer) return

      // Idle fast path: skip rect reads while nothing could have moved since the last full pass.
      if (
        !dirtyRef.current &&
        marginTopRef.current === 0 &&
        viewport.scrollTop === lastScrollTopRef.current &&
        viewport.clientHeight === lastClientSizeRef.current &&
        performance.now() - lastFullPassTimeRef.current < IDLE_FULL_PASS_INTERVAL
      ) {
        return
      }

      dirtyRef.current = false
      lastScrollTopRef.current = viewport.scrollTop
      lastClientSizeRef.current = viewport.clientHeight
      lastFullPassTimeRef.current = performance.now()

      const topElement = topSpacer.nextElementSibling ?? bottomSpacer
      const bottomElement = bottomSpacer.previousElementSibling ?? topSpacer
      const viewportRect = viewport.getBoundingClientRect()
      const topSpacerRect = topSpacer.getBoundingClientRect()
      const bottomSpacerRect = bottomSpacer.getBoundingClientRect()
      const limitTop = viewportRect.top - overscanSize
      const limitBottom = viewportRect.bottom + overscanSize

      if (
        (marginTopRef.current < 0 && topSpacerRect.top - marginTopRef.current >= limitTop) ||
        (marginTopRef.current > 0 && topSpacerRect.top >= limitTop)
      ) {
        topSpacer.style.marginTop = '0px'
        viewport.style.overflowY = 'hidden'
        viewport.scrollTop += -marginTopRef.current
        viewport.style.overflowY = ''
        marginTopRef.current = 0
        return
      }

      if (estimatedItemHeight === 0 || estimatedItemMargin === -1) {
        let itemsHeightSum = 0
        findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: element => {
            itemsHeightSum += element.getBoundingClientRect().height
            return false
          },
        })
        if (!itemsHeightSum) return

        const renderedItemsCount = endIndex - startIndex + 1
        const nextItemHeight =
          estimatedItemHeight === 0 ? Math.ceil(itemsHeightSum / renderedItemsCount) : estimatedItemHeight
        const nextItemMargin =
          estimatedItemMargin === -1
            ? Math.ceil((bottomSpacerRect.top - topSpacerRect.bottom - itemsHeightSum) / renderedItemsCount)
            : estimatedItemMargin
        setItemDimensions([nextItemHeight, nextItemMargin])
        return
      }

      const topSecondElement =
        topElement === bottomSpacer ? bottomSpacer : (topElement.nextElementSibling ?? bottomSpacer)
      const bottomSecondElement =
        bottomElement === topSpacer ? topSpacer : (bottomElement.previousElementSibling ?? topSpacer)
      const averageSize = Math.ceil((bottomSpacerRect.top - topSpacerRect.bottom) / (endIndex + 1 - startIndex))
      const isAllAboveTop = topSpacerRect.bottom > limitBottom
      const isAllBelowBottom = bottomSpacerRect.top < limitTop
      const isInView = !isAllAboveTop && !isAllBelowBottom
      const isTopBelowTop = isInView && topSpacerRect.bottom > limitTop
      const isBottomAboveBottom = isInView && bottomSpacerRect.top < limitBottom
      const isBottomSecondAboveTop =
        isInView &&
        (bottomSecondElement === topSpacer ? topSpacerRect : bottomSecondElement.getBoundingClientRect()).bottom >
          limitBottom
      const isTopSecondAboveTop =
        isInView &&
        (topSecondElement === bottomSpacer ? bottomSpacerRect : topSecondElement.getBoundingClientRect()).top < limitTop
      let nextStartIndex = startIndex
      let nextEndIndex = endIndex

      if (isAllAboveTop) {
        nextStartIndex -= getDiff(topSpacerRect.bottom, limitTop, averageSize)
        nextEndIndex -= getDiff(bottomSpacerRect.top, limitBottom, averageSize)
      }
      if (isAllBelowBottom) {
        nextEndIndex += getDiff(bottomSpacerRect.top, limitBottom, averageSize)
        nextStartIndex += getDiff(topSpacerRect.bottom, limitTop, averageSize)
      }
      if (isTopBelowTop) {
        nextStartIndex -= getDiff(topSpacerRect.bottom, limitTop, averageSize)
      }
      if (isBottomAboveBottom) {
        nextEndIndex += getDiff(bottomSpacerRect.top, limitBottom, averageSize)
      }
      if (isBottomSecondAboveTop) {
        const [, index] = findElement({
          fromElement: bottomElement,
          toElement: topSpacer,
          fromIndex: endIndex,
          asc: false,
          compare: element => element.getBoundingClientRect().bottom <= limitBottom,
        })
        if (index !== -1) nextEndIndex = index + 1
      }
      if (isTopSecondAboveTop) {
        const [, index] = findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: element => element.getBoundingClientRect().top >= limitTop,
        })
        if (index !== -1) nextStartIndex = index - 1
      }

      nextStartIndex = clamp(0, nextStartIndex, maxIndex)
      nextEndIndex = clamp(nextStartIndex, nextEndIndex, maxIndex)
      if (nextStartIndex === startIndex && nextEndIndex === endIndex) return

      if (nextStartIndex < startIndex) {
        anchorElementRef.current = topElement
        anchorIndexRef.current = startIndex
      } else if (nextStartIndex > startIndex) {
        const [anchorElement, anchorElementIndex] = findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: (element, index) => {
            if (index === nextStartIndex) return true
            const height = element.getBoundingClientRect().height
            if (height !== estimatedItemHeight) cache[index] = height
            return false
          },
        })
        if (anchorElement) {
          anchorElementRef.current = anchorElement
          anchorIndexRef.current = anchorElementIndex
        } else {
          anchorElementRef.current = bottomElement
          anchorIndexRef.current = endIndex
        }
      }

      setIndexes([nextStartIndex, nextEndIndex])
    }
  })

  // Read during render on purpose: the anchor's offset before this commit moves it.
  const anchorOnRender = anchorElementRef.current
  const viewportOnRender = viewportRef.current
  const anchorHeightOnRender =
    anchorOnRender && viewportOnRender && topSpacerRef.current
      ? anchorOnRender.getBoundingClientRect().top - viewportOnRender.getBoundingClientRect().top
      : undefined

  // Without native overflow anchoring, keep the anchor row still when rows above it mount or unmount.
  useLayoutEffect(() => {
    anchorElementRef.current = null
    const anchorIndex = anchorIndexRef.current
    anchorIndexRef.current = -1

    const viewport = viewportRef.current
    const topSpacer = topSpacerRef.current
    const bottomSpacer = bottomSpacerRef.current
    if (
      anchorIndex === -1 ||
      !viewport ||
      !topSpacer ||
      !bottomSpacer ||
      anchorHeightOnRender === undefined ||
      IS_OVERFLOW_ANCHOR_SUPPORTED
    ) {
      return
    }

    let top: number | null = null
    if (anchorIndex >= startIndex && anchorIndex <= endIndex) {
      const [anchorElement] = findElement({
        fromElement: topSpacer.nextElementSibling ?? bottomSpacer,
        toElement: bottomSpacer,
        fromIndex: startIndex,
        compare: (_, index) => index === anchorIndex,
      })
      if (anchorElement) top = anchorElement.getBoundingClientRect().top
    } else if (anchorIndex < startIndex) {
      top =
        topSpacer.getBoundingClientRect().top +
        estimateSize(cache, 0, anchorIndex, estimatedItemHeight, itemHeightWithMargin)
    } else if (anchorIndex <= maxIndex) {
      top =
        bottomSpacer.getBoundingClientRect().top +
        estimateSize(cache, endIndex + 1, anchorIndex, estimatedItemHeight, itemHeightWithMargin)
    }
    if (top === null) return

    const offset = top - viewport.getBoundingClientRect().top - anchorHeightOnRender
    if (!offset) return
    if (IS_TOUCH_DEVICE) {
      marginTopRef.current -= offset
      topSpacer.style.marginTop = `${marginTopRef.current}px`
      return
    }
    viewport.scrollTop += offset
  }, [startIndex])

  useLayoutEffect(() => {
    if (paused) return
    let frameId = 0
    const frame = () => {
      frameId = requestAnimationFrame(frame)
      mainFrameRef.current()
    }
    frame()
    return () => cancelAnimationFrame(frameId)
  }, [paused])

  return (
    <>
      <div ref={topSpacerRef} style={topSpacerStyle} />
      {items.slice(startIndex, endIndex + 1).map(item => children(item))}
      <div ref={bottomSpacerRef} style={bottomSpacerStyle} />
    </>
  )
}
