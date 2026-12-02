/** Pure rate-decision core for auto-seek (自动追帧), unit-testable without a browser. */

// Speedup `[delta, rate]` (delta = bufferLen - threshold); slowdown `[absBufferLen, rate]` (compared to bufferLen directly, no offset).
const SPEEDUP_LADDER: ReadonlyArray<readonly [number, number]> = [
  [2, 1.3],
  [1, 1.2],
  [0, 1.1],
]
const SLOWDOWN_LADDER: ReadonlyArray<readonly [number, number]> = [
  [0.2, 0.1],
  [0.3, 0.3],
  [0.6, 0.6],
]

// Below this buffer level we slow playback to dodge a stall, regardless of target.
const SLOWDOWN_CEILING = SLOWDOWN_LADDER[SLOWDOWN_LADDER.length - 1][0]
// Idle band between slowdown ceiling and speedup floor; without a gap the controller can never rest.
const STABLE_DEAD_BAND = 0.2
/** Lowest target that keeps an idle dead-band; below it the speedup floor enters the slowdown zone and rate oscillates 0.6x ↔ 1.1x forever. */
export const MIN_STABLE_THRESHOLD = SLOWDOWN_CEILING + STABLE_DEAD_BAND

// Chrome passes audio through untouched within ±1/(0.02·sampleRate) of 1x (±0.1% at 48 kHz, ±0.6% at 8 kHz) and
// time-stretches other rates; each switch between the two pops. 1% off 1x stays stretched at any output rate.
const IDLE_RATE_OFFSET = 0.01
/** Dead-band rate with `avoidPops`: inaudibly under 1x, so the buffer creeps up to the target instead of resting at a popping 1x. */
export const IDLE_SLOW_RATE = 1 - IDLE_RATE_OFFSET
/** Inaudibly over 1x; trims an over-target buffer while only idle rates are allowed. */
export const IDLE_FAST_RATE = 1 + IDLE_RATE_OFFSET

/** Whether `rate` is 1x or an idle rate, i.e. not audibly catching up or slowing down. */
export function isIdleRate(rate: number): boolean {
  return Math.abs(rate - 1) < IDLE_RATE_OFFSET * 1.5
}

/** Options for {@link decidePlaybackRate}. */
export interface RateDecisionOptions {
  /** Restrict live decisions to the idle rates (hidden tab without `autoSeekWhenHidden`): latency holds, nothing audibly speeds up or slows down. */
  idleOnly?: boolean
  /** Idle at 0.99x/1.01x instead of exactly 1x so Chrome's time-stretcher never switches off (`autoSeekAvoidPops`). Default true. */
  avoidPops?: boolean
}

/**
 * Decide the playbackRate from current buffer state; `null` means make no decision (leave rate untouched, just reflect in metrics).
 *
 * @param bufferLen  Seconds buffered ahead of `currentTime`.
 * @param threshold  Target buffered-ahead window (`autoSeekBufferThreshold`).
 * @param duration   `mediaElement.duration`, the live/recording discriminator: non-finite (Infinity or NaN) ⇒ live; finite positive ⇒ recording/轮播/replay (VOD, no live edge) so we hold 1x.
 */
export function decidePlaybackRate(
  bufferLen: number,
  threshold: number,
  duration: number,
  { idleOnly = false, avoidPops = true }: RateDecisionOptions = {}
): number | null {
  // Recording / round-play guard: finite duration ⇒ not live ⇒ hold 1x.
  if (Number.isFinite(duration) && duration > 0) return 1

  if (!Number.isFinite(threshold) || threshold <= 0) return null

  // Floor above the slowdown ceiling so an idle dead-band survives (see MIN_STABLE_THRESHOLD).
  const effectiveThreshold = Math.max(threshold, MIN_STABLE_THRESHOLD)
  const idleSlow = avoidPops ? IDLE_SLOW_RATE : 1
  const idleFast = avoidPops ? IDLE_FAST_RATE : 1

  if (idleOnly) return bufferLen > effectiveThreshold ? idleFast : idleSlow

  // Slowdown first: an imminent stall is more user-visible than slightly-high latency.
  for (const [bufThres, rate] of SLOWDOWN_LADDER) {
    if (bufferLen < bufThres) return rate
  }

  const over = bufferLen - effectiveThreshold
  for (const [delta, rate] of SPEEDUP_LADDER) {
    if (over > delta) return rate
  }

  return idleSlow
}
