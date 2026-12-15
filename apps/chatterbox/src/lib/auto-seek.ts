/**
 * Auto-seek (自动追帧): nudge `playbackRate` to keep the buffered-ahead window near `autoSeekBufferThreshold` seconds,
 * driven by media events rather than polling. Ladder/defaults adapted from c-basalt's `Bilibili直播自动追帧` (GPL-3.0).
 */

import { effect } from '@preact/signals'

import {
  BUFFER_LOW_WINDOW_MS,
  type BufferedRanges,
  bufferedAhead,
  createSlidingMin,
  decidePlaybackRate,
  findHoleSkip,
  isLiveDuration,
  RATE_EPSILON,
} from './auto-seek-rate'
import { isTabHidden } from './page-visibility'
import { getAudioOnlyElement, getPlayerVideo } from './player-dom'
import {
  audioOnlyActive,
  autoSeekAvoidPops,
  autoSeekBufferThreshold,
  autoSeekCurrentBufferLen,
  autoSeekCurrentBufferLow,
  autoSeekCurrentRate,
  autoSeekEnabled,
  autoSeekWhenHidden,
} from './store'

// Throttle adjacent ticks so a `progress`+`timeupdate` burst doesn't cause multiple
// `playbackRate` writes. 150ms: below the ~150ms perceptible window, above burst spacing (<16ms).
const TICK_THROTTLE_MS = 150

/** Media element we currently have listeners on (page `<video>` or hidden audio-only `<audio>`). */
let attachedMedia: HTMLMediaElement | null = null
let containerObserver: MutationObserver | null = null
let lastTickAt = 0
let pendingTickTimer: ReturnType<typeof setTimeout> | null = null
let stateEffectDispose: (() => void) | null = null

/** Recent buffer readings of `attachedMedia`; reset whenever the target element changes. */
const bufferLowTracker = createSlidingMin(BUFFER_LOW_WINDOW_MS)

/**
 * Pick the element to seek on: hidden `<audio>` in audio-only mode (native player stopped), else the `<video>`.
 * @returns `null` during transitions (element not yet mounted / being torn down) — caller skips the tick.
 */
function getMediaTarget(): HTMLMediaElement | null {
  return audioOnlyActive.value ? getAudioOnlyElement() : getPlayerVideo()
}

/** `m.buffered` as pairs; `null` when nothing is buffered. */
function readBuffered(m: HTMLMediaElement): BufferedRanges | null {
  // Read once: each `buffered` access is a new static snapshot, so its indices can't shift mid-loop.
  const b = m.buffered
  const ranges: Array<[number, number]> = []
  for (let i = 0; i < b.length; i++) ranges.push([b.start(i), b.end(i)])
  return ranges.length > 0 ? ranges : null
}

function setRate(m: HTMLMediaElement, rate: number): void {
  if (Math.abs(m.playbackRate - rate) < RATE_EPSILON) {
    // Re-sync the signal in case another script wrote `playbackRate` directly.
    if (Math.abs(autoSeekCurrentRate.value - m.playbackRate) > RATE_EPSILON) {
      autoSeekCurrentRate.value = m.playbackRate
    }
    return
  }
  m.playbackRate = rate
  autoSeekCurrentRate.value = rate
}

/** Zero the metrics panel's readings. */
function resetMetrics(): void {
  autoSeekCurrentBufferLen.value = 0
  autoSeekCurrentBufferLow.value = 0
  autoSeekCurrentRate.value = 1
}

/** Inspect the current media buffer and maybe adjust `playbackRate`. */
function tick(): void {
  const m = getMediaTarget()
  if (!m) return
  const ranges = readBuffered(m)
  if (m.paused) {
    // Publish at-rest values so the metrics panel isn't stale.
    autoSeekCurrentRate.value = m.playbackRate
    if (ranges) {
      const buf = bufferedAhead(ranges, m.currentTime)
      autoSeekCurrentBufferLen.value = buf
      autoSeekCurrentBufferLow.value = buf
    }
    return
  }
  if (!ranges) return

  // Not gated on `seeking`: B站's own recovery seeks often land inside a hole and stay pending there.
  if (m.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && isLiveDuration(m.duration)) {
    const skipTo = findHoleSkip(ranges, m.currentTime)
    if (skipTo !== null) {
      m.currentTime = skipTo
      return
    }
  }

  const bufferLen = bufferedAhead(ranges, m.currentTime)
  const bufferLow = bufferLowTracker.push(performance.now(), bufferLen)
  autoSeekCurrentBufferLen.value = bufferLen
  autoSeekCurrentBufferLow.value = bufferLow

  // `null` = core declines (misconfigured threshold); leave the rate alone.
  const target = decidePlaybackRate(bufferLen, autoSeekBufferThreshold.value, m.duration, {
    bufferLow,
    idleOnly: isTabHidden() && !autoSeekWhenHidden.value,
    avoidPops: autoSeekAvoidPops.value,
  })
  if (target === null) {
    autoSeekCurrentRate.value = m.playbackRate
    return
  }
  setRate(m, target)
}

function scheduleTick(): void {
  const now = Date.now()
  const elapsed = now - lastTickAt
  if (elapsed >= TICK_THROTTLE_MS) {
    lastTickAt = now
    tick()
    return
  }
  // Coalesce: a queued tick will pick up the latest state when it fires.
  if (pendingTickTimer !== null) return
  pendingTickTimer = setTimeout(() => {
    pendingTickTimer = null
    lastTickAt = Date.now()
    tick()
  }, TICK_THROTTLE_MS - elapsed)
}

const EVENTS_OF_INTEREST: ReadonlyArray<keyof HTMLMediaElementEventMap> = [
  // primary trigger: fires as the buffer grows (2-10Hz on live streams)
  'progress',
  // stall — catches a buffer drained between two `timeupdate`s
  'waiting',
  // safety net: fires ~4Hz so a sustained out-of-target buffer can't sit unfixed
  'timeupdate',
  // resync after stall/seek
  'playing',
  // reflect an external rate override in the metrics panel; doesn't seek
  'ratechange',
]

function attachListeners(m: HTMLMediaElement): void {
  if (attachedMedia === m) return
  detachListeners()
  for (const evt of EVENTS_OF_INTEREST) {
    m.addEventListener(evt, scheduleTick, { passive: true })
  }
  attachedMedia = m
  // Run an immediate tick so the metrics panel populates right away.
  scheduleTick()
}

function detachListeners(): void {
  bufferLowTracker.reset()
  if (!attachedMedia) return
  for (const evt of EVENTS_OF_INTEREST) {
    attachedMedia.removeEventListener(evt, scheduleTick)
  }
  attachedMedia = null
}

/** Attach to the current target element, or drop a vanished one until it's back. */
function syncTarget(): void {
  const target = getMediaTarget()
  if (target) {
    attachListeners(target)
  } else if (attachedMedia) {
    detachListeners()
    resetMetrics()
  }
}

// Re-resolve the target on a video↔audio-only flip right away: until the observer fires, the seeker would otherwise
// keep ticking an element the native player no longer feeds, publishing misleading buffer numbers.
effect(() => {
  void audioOnlyActive.value // subscribe; read is the dependency trigger, value unused
  if (autoSeekEnabled.value) syncTarget()
})

/** Drop the observer, listeners and pending tick; rates and metrics stay as they are. */
function teardown(): void {
  containerObserver?.disconnect()
  containerObserver = null
  detachListeners()
  document.removeEventListener('visibilitychange', scheduleTick)
  if (pendingTickTimer !== null) {
    clearTimeout(pendingTickTimer)
    pendingTickTimer = null
  }
}

/** Wire up auto-seek. Idempotent; tracks `autoSeekEnabled` so toggling takes effect without reload. */
export function startAutoSeek(): void {
  if (stateEffectDispose) return
  stateEffectDispose = effect(() => {
    if (autoSeekEnabled.value) {
      if (!containerObserver) {
        syncTarget()
        // Document-wide, cold start included: B站 (quality/roundplay) and audio-only engage/refresh swap the target.
        containerObserver = new MutationObserver(syncTarget)
        containerObserver.observe(document.documentElement, { childList: true, subtree: true })
      }
      document.addEventListener('visibilitychange', scheduleTick)
      return
    }
    teardown()
    resetMetrics()
    // Restore both possible targets to 1x — either could be sitting at a nudged rate.
    for (const m of [getPlayerVideo(), getAudioOnlyElement()]) {
      if (m && Math.abs(m.playbackRate - 1) > RATE_EPSILON) m.playbackRate = 1
    }
  })
}

export function stopAutoSeek(): void {
  stateEffectDispose?.()
  stateEffectDispose = null
  teardown()
}
