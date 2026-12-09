import type { ComponentChildren, Ref } from 'preact'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

// Preact port of LAPLACE Chat's `lib/viewport-list` (its fork of react-viewport-list 7.1.2), vertical `items` mode only.

const IS_TOUCH_DEVICE = (() => {
  try {
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0
  } catch {
    return false
  }
})()

const IS_OVERFLOW_ANCHOR_SUPPORTED = (() => {
  try {
    return CSS.supports('overflow-anchor: auto')
  } catch {
    return false
  }
})()

const SHOULD_DELAY_SCROLL = IS_TOUCH_DEVICE && !IS_OVERFLOW_ANCHOR_SUPPORTED

// Max ms between full passes while idle; bounds staleness from layout changes the list can't see (e.g. images loading).
const IDLE_FULL_PASS_INTERVAL = 500

const NO_CACHE: readonly number[] = []

const clamp = (min: number, value: number, max = Infinity) => Math.max(Math.min(value, max), min)

const getDiff = (value1: number, value2: number, step: number) => Math.ceil(Math.abs(value1 - value2) / step)

function range(from: number, to: number): number[] {
  const out: number[] = []
  for (let i = from; i < to; i++) out.push(i)
  return out
}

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

/** Sums cached heights' deviation from the estimate on top of `count` estimated rows. */
function estimateSize(
  cache: readonly number[],
  from: number,
  to: number,
  count: number,
  itemSize: number,
  step: number
): number {
  return cache.slice(from, to).reduce((sum, next) => sum + (next - itemSize), count * step)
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

export interface ScrollToIndexOptions {
  index?: number
  alignToTop?: boolean
  offset?: number
  delay?: number
  prerender?: number
}

export interface ViewportListHandle {
  scrollToIndex: (options: ScrollToIndexOptions) => void
  getScrollPosition: () => { index: number; offset: number }
}

export interface ViewportListProps<T> {
  items: readonly T[]
  /** Renders one row; it must return exactly one keyed element, since rows are measured as DOM siblings. */
  children: (item: T, index: number) => ComponentChildren
  /** The scroll container the list sits in. */
  viewportRef: { current: HTMLElement | null }
  /** Row height estimate in px; 0 measures the first rendered rows. */
  itemSize?: number
  /** Gap estimate in px between rows; -1 measures it. */
  itemMargin?: number
  /** Rows rendered past each viewport edge, in estimated row heights. */
  overscan?: number
  onViewportIndexesChange?: (indexes: [first: number, last: number]) => void
  overflowAnchor?: 'none' | 'auto'
  /** Remember measured row heights so spacers stay accurate far from the viewport. */
  withCache?: boolean
  /** Skip a frame's re-render when the scroll jumped more than this many px (0 = never). */
  scrollThreshold?: number
  /** Running count of rows prepended to `items`, so the rendered range follows the rows it showed. */
  indexesShift?: number
  /** Stops polling layout, e.g. while hidden; the rendered rows, and so the scroll position, stay. */
  paused?: boolean
  ref?: Ref<ViewportListHandle>
}

/**
 * Virtualized list for rows of varying height: renders only the rows near the viewport between two spacers.
 * Polls layout every animation frame (cheaply while idle), so pause or unmount it while it is hidden.
 */
export function ViewportList<T>({
  items,
  children,
  viewportRef,
  itemSize = 0,
  itemMargin = -1,
  overscan = 1,
  onViewportIndexesChange,
  overflowAnchor = 'auto',
  withCache = true,
  scrollThreshold = 0,
  indexesShift = 0,
  paused = false,
  ref,
}: ViewportListProps<T>) {
  const maxIndex = items.length - 1
  const [[estimatedItemHeight, estimatedItemMargin], setItemDimensions] = useState<[number, number]>(() => [
    clamp(0, itemSize),
    clamp(-1, itemMargin),
  ])
  const itemHeightWithMargin = clamp(0, estimatedItemHeight + estimatedItemMargin)
  const overscanSize = clamp(0, Math.ceil(overscan * itemHeightWithMargin))
  const [indexes, setIndexes] = useState<[number, number]>([-1, -1])
  const anchorElementRef = useRef<Element | null>(null)
  const anchorIndexRef = useRef(-1)
  const topSpacerRef = useRef<HTMLDivElement>(null)
  const bottomSpacerRef = useRef<HTMLDivElement>(null)
  const ignoreOverflowAnchorRef = useRef(false)
  const lastIndexesShiftRef = useRef(indexesShift)
  const cacheRef = useRef<number[]>([])
  const scrollToIndexOptionsRef = useRef<Required<ScrollToIndexOptions> | null>(null)
  const scrollToIndexTimeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const marginTopRef = useRef(0)
  const viewportIndexesRef = useRef<[number, number]>([-1, -1])
  const scrollTopRef = useRef<number | null>(null)
  const dirtyRef = useRef(true)
  const lastScrollTopRef = useRef<number | null>(null)
  const lastClientSizeRef = useRef<number | null>(null)
  const lastFullPassTimeRef = useRef(0)

  // Normalizes the state tuple in place, as upstream does, so a shift lands without an extra render.
  const [startIndex, endIndex] = useMemo(() => {
    indexes[0] = clamp(0, indexes[0], maxIndex)
    indexes[1] = clamp(indexes[0], indexes[1], maxIndex)

    const shift = indexesShift - lastIndexesShiftRef.current
    lastIndexesShiftRef.current = indexesShift
    const topSpacer = topSpacerRef.current
    if (topSpacer && shift) {
      indexes[0] = clamp(0, indexes[0] + shift, maxIndex)
      indexes[1] = clamp(indexes[0], indexes[1] + shift, maxIndex)
      anchorElementRef.current = topSpacer.nextElementSibling
      anchorIndexRef.current = indexes[0]
      ignoreOverflowAnchorRef.current = true
    }
    return indexes
  }, [indexesShift, indexes, maxIndex])

  const cache = withCache ? cacheRef.current : NO_CACHE
  const topSpacerStyle = useMemo(
    () =>
      spacerStyle(
        estimateSize(cache, 0, startIndex, startIndex, estimatedItemHeight, itemHeightWithMargin),
        marginTopRef.current
      ),
    [cache, startIndex, itemHeightWithMargin, estimatedItemHeight]
  )
  const bottomSpacerStyle = useMemo(
    () =>
      spacerStyle(
        estimateSize(cache, endIndex + 1, maxIndex + 1, maxIndex - endIndex, estimatedItemHeight, itemHeightWithMargin)
      ),
    [cache, endIndex, maxIndex, itemHeightWithMargin, estimatedItemHeight]
  )

  const mainFrameRef = useRef(() => {})
  const getScrollPositionRef = useRef(() => ({ index: -1, offset: 0 }))

  // No deps: refreshes the frame callbacks with this render's indexes and estimates.
  useLayoutEffect(() => {
    dirtyRef.current = true
    mainFrameRef.current = () => {
      const viewport = viewportRef.current
      const topSpacer = topSpacerRef.current
      const bottomSpacer = bottomSpacerRef.current
      if (!viewport || !topSpacer || !bottomSpacer) return

      // Idle fast path: skip rect reads while nothing could have moved since the last full pass.
      if (!dirtyRef.current && !scrollToIndexOptionsRef.current && marginTopRef.current === 0) {
        if (
          viewport.scrollTop === lastScrollTopRef.current &&
          viewport.clientHeight === lastClientSizeRef.current &&
          performance.now() - lastFullPassTimeRef.current < IDLE_FULL_PASS_INTERVAL
        ) {
          return
        }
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
      const limitTop = viewportRect.top
      const limitBottom = viewportRect.bottom
      const limitTopWithOverscan = limitTop - overscanSize
      const limitBottomWithOverscan = limitBottom + overscanSize

      if (
        (marginTopRef.current < 0 && topSpacerRect.top - marginTopRef.current >= limitTopWithOverscan) ||
        (marginTopRef.current > 0 && topSpacerRect.top >= limitTopWithOverscan) ||
        (marginTopRef.current && scrollToIndexOptionsRef.current)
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

      if (scrollToIndexTimeoutIdRef.current) return

      const scrollTo = scrollToIndexOptionsRef.current
      if (scrollTo) {
        const targetIndex = clamp(0, scrollTo.index, maxIndex)
        if (targetIndex < startIndex || targetIndex > endIndex) {
          setIndexes([targetIndex - scrollTo.prerender, targetIndex + scrollTo.prerender])
          return
        }

        const [targetElement] = findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: (_, index) => index === targetIndex,
        })
        if (!targetElement) return

        const { alignToTop, offset, delay } = scrollTo
        scrollToIndexOptionsRef.current = null
        const scrollToElement = () => {
          const elementRect = targetElement.getBoundingClientRect()
          const shift = alignToTop
            ? elementRect.top - limitTop + offset
            : elementRect.bottom - limitTop - viewport.clientHeight + offset
          viewport.scrollTop += shift
          scrollToIndexTimeoutIdRef.current = null
        }
        const scrollToElementDelay = delay < 0 && SHOULD_DELAY_SCROLL ? 30 : delay
        if (scrollToElementDelay > 0) {
          scrollToIndexTimeoutIdRef.current = setTimeout(scrollToElement, scrollToElementDelay)
          return
        }
        scrollToElement()
        return
      }

      if (scrollTopRef.current === null) {
        scrollTopRef.current = viewport.scrollTop
      } else if (scrollTopRef.current !== viewport.scrollTop) {
        const diff = Math.abs(viewport.scrollTop - scrollTopRef.current)
        scrollTopRef.current = viewport.scrollTop
        if (scrollThreshold > 0 && diff > scrollThreshold) return
      }

      const topSecondElement =
        topElement === bottomSpacer ? bottomSpacer : (topElement.nextElementSibling ?? bottomSpacer)
      const bottomSecondElement =
        bottomElement === topSpacer ? topSpacer : (bottomElement.previousElementSibling ?? topSpacer)
      const averageSize = Math.ceil((bottomSpacerRect.top - topSpacerRect.bottom) / (endIndex + 1 - startIndex))
      const isAllAboveTop = topSpacerRect.bottom > limitBottomWithOverscan
      const isAllBelowBottom = bottomSpacerRect.top < limitTopWithOverscan
      const isTopBelowTop = !isAllAboveTop && !isAllBelowBottom && topSpacerRect.bottom > limitTopWithOverscan
      const isBottomAboveBottom = !isAllAboveTop && !isAllBelowBottom && bottomSpacerRect.top < limitBottomWithOverscan
      const isBottomSecondAboveTop =
        !isAllAboveTop &&
        !isAllBelowBottom &&
        (bottomSecondElement === topSpacer ? topSpacerRect : bottomSecondElement.getBoundingClientRect()).bottom >
          limitBottomWithOverscan
      const isTopSecondAboveTop =
        !isAllAboveTop &&
        !isAllBelowBottom &&
        (topSecondElement === bottomSpacer ? bottomSpacerRect : topSecondElement.getBoundingClientRect()).top <
          limitTopWithOverscan
      let nextStartIndex = startIndex
      let nextEndIndex = endIndex

      if (isAllAboveTop) {
        nextStartIndex -= getDiff(topSpacerRect.bottom, limitTopWithOverscan, averageSize)
        nextEndIndex -= getDiff(bottomSpacerRect.top, limitBottomWithOverscan, averageSize)
      }
      if (isAllBelowBottom) {
        nextEndIndex += getDiff(bottomSpacerRect.top, limitBottomWithOverscan, averageSize)
        nextStartIndex += getDiff(topSpacerRect.bottom, limitTopWithOverscan, averageSize)
      }
      if (isTopBelowTop) {
        nextStartIndex -= getDiff(topSpacerRect.bottom, limitTopWithOverscan, averageSize)
      }
      if (isBottomAboveBottom) {
        nextEndIndex += getDiff(bottomSpacerRect.top, limitBottomWithOverscan, averageSize)
      }
      if (isBottomSecondAboveTop) {
        const [, index] = findElement({
          fromElement: bottomElement,
          toElement: topSpacer,
          fromIndex: endIndex,
          asc: false,
          compare: element => element.getBoundingClientRect().bottom <= limitBottomWithOverscan,
        })
        if (index !== -1) nextEndIndex = index + 1
      }
      if (isTopSecondAboveTop) {
        const [, index] = findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: element => element.getBoundingClientRect().top >= limitTopWithOverscan,
        })
        if (index !== -1) nextStartIndex = index - 1
      }

      if (onViewportIndexesChange) {
        let [, startViewportIndex] = findElement({
          fromElement: topElement,
          toElement: bottomSpacer,
          fromIndex: startIndex,
          compare: element => element.getBoundingClientRect().bottom > limitTop,
        })
        if (startViewportIndex === -1) startViewportIndex = startIndex

        let [, endViewportIndex] = findElement({
          fromElement: bottomElement,
          toElement: topSpacer,
          fromIndex: endIndex,
          asc: false,
          compare: element => element.getBoundingClientRect().top < limitBottom,
        })
        if (endViewportIndex === -1) endViewportIndex = endIndex

        if (
          startViewportIndex !== viewportIndexesRef.current[0] ||
          endViewportIndex !== viewportIndexesRef.current[1]
        ) {
          viewportIndexesRef.current = [startViewportIndex, endViewportIndex]
          onViewportIndexesChange(viewportIndexesRef.current)
        }
      }

      nextStartIndex = clamp(0, nextStartIndex, maxIndex)
      nextEndIndex = clamp(nextStartIndex, nextEndIndex, maxIndex)
      if (nextStartIndex === startIndex && nextEndIndex === endIndex) return

      if (nextStartIndex !== startIndex) {
        if (startIndex >= nextStartIndex) {
          anchorElementRef.current = topElement
          anchorIndexRef.current = startIndex
        } else {
          const [anchorElement, anchorElementIndex] = findElement({
            fromElement: topElement,
            toElement: bottomSpacer,
            fromIndex: startIndex,
            compare: (element, index) => {
              if (index === nextStartIndex) return true
              const height = element.getBoundingClientRect().height
              if (withCache && height !== estimatedItemHeight) cacheRef.current[index] = height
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
      }

      setIndexes([nextStartIndex, nextEndIndex])
    }

    getScrollPositionRef.current = () => {
      const viewport = viewportRef.current
      const topSpacer = topSpacerRef.current
      const bottomSpacer = bottomSpacerRef.current
      let scrollIndex = -1
      let scrollOffset = 0
      if (!viewport || !topSpacer || !bottomSpacer) return { index: scrollIndex, offset: scrollOffset }

      const limitTop = viewport.getBoundingClientRect().top
      findElement({
        fromElement: topSpacer.nextElementSibling ?? bottomSpacer,
        toElement: bottomSpacer,
        fromIndex: startIndex,
        compare: (element, index) => {
          const rect = element.getBoundingClientRect()
          scrollIndex = index
          scrollOffset = limitTop - rect.top
          return rect.bottom > limitTop
        },
      })
      return { index: scrollIndex, offset: scrollOffset }
    }
  })

  // Read during render on purpose: the anchor's offset before this commit moves it.
  let anchorHeightOnRender: number | undefined
  const viewportOnRender = anchorElementRef.current ? viewportRef.current : null
  if (anchorElementRef.current && viewportOnRender && topSpacerRef.current) {
    anchorHeightOnRender =
      anchorElementRef.current.getBoundingClientRect().top - viewportOnRender.getBoundingClientRect().top
  }

  // Without native overflow anchoring, keep the anchor row still when rows above it mount or unmount.
  useLayoutEffect(() => {
    anchorElementRef.current = null
    const anchorIndex = anchorIndexRef.current
    const ignoreOverflowAnchor = ignoreOverflowAnchorRef.current
    anchorIndexRef.current = -1
    ignoreOverflowAnchorRef.current = false

    const viewport = viewportRef.current
    const topSpacer = topSpacerRef.current
    const bottomSpacer = bottomSpacerRef.current
    if (
      anchorIndex === -1 ||
      !viewport ||
      !topSpacer ||
      !bottomSpacer ||
      anchorHeightOnRender === undefined ||
      (IS_OVERFLOW_ANCHOR_SUPPORTED && overflowAnchor !== 'none' && !ignoreOverflowAnchor)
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
        estimateSize(cache, 0, anchorIndex, anchorIndex, estimatedItemHeight, itemHeightWithMargin)
    } else if (anchorIndex <= maxIndex) {
      top =
        bottomSpacer.getBoundingClientRect().top +
        estimateSize(
          cache,
          endIndex + 1,
          anchorIndex,
          anchorIndex - 1 - endIndex,
          estimatedItemHeight,
          itemHeightWithMargin
        )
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
    return () => {
      cancelAnimationFrame(frameId)
      if (scrollToIndexTimeoutIdRef.current) clearTimeout(scrollToIndexTimeoutIdRef.current)
      scrollToIndexTimeoutIdRef.current = null
    }
  }, [paused])

  useImperativeHandle(
    ref ?? null,
    () => ({
      scrollToIndex: ({ index = -1, alignToTop = true, offset = 0, delay = -1, prerender = 0 }) => {
        scrollToIndexOptionsRef.current = { index, alignToTop, offset, delay, prerender }
        mainFrameRef.current()
      },
      getScrollPosition: () => getScrollPositionRef.current(),
    }),
    []
  )

  return (
    <>
      <div ref={topSpacerRef} style={topSpacerStyle} />
      {items.length > 0 && range(startIndex, endIndex + 1).map(index => children(items[index], index))}
      <div ref={bottomSpacerRef} style={bottomSpacerStyle} />
    </>
  )
}
