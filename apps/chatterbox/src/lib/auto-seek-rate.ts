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
/** `playbackRate` deltas below this are FP noise, not worth a write; half the idle offset so idle writes still land. */
export const RATE_EPSILON = IDLE_RATE_OFFSET / 2

/** Whether `rate` is 1x or an idle rate, i.e. not audibly catching up or slowing down. */
export function isIdleRate(rate: number): boolean {
  return Math.abs(rate - 1) < IDLE_RATE_OFFSET * 1.5
}

/** Whether `duration` is a live stream's (Infinity, or NaN on mpegts.js before metadata) rather than a recording's. */
export function isLiveDuration(duration: number): boolean {
  return !(Number.isFinite(duration) && duration > 0)
}

/** `HTMLMediaElement.buffered` as ascending `[start, end]` pairs, in seconds. */
export type BufferedRanges = ReadonlyArray<readonly [number, number]>

/** Seconds buffered after `currentTime`, holes excluded: what plays before a stall once holes are skipped. */
export function bufferedAhead(ranges: BufferedRanges, currentTime: number): number {
  let total = 0
  for (const [start, end] of ranges) total += Math.max(0, end - Math.max(start, currentTime))
  return total
}

// Chrome stalls up to ~0.2 s short of the end of the playhead's range; later ranges get no slack.
const HOLE_STALL_SLACK = 0.3
// B站's holes are skipped segments: usually 0.2–3.2 s, 20–50 s after a download stall. Wider spans are left to B站.
const MAX_HOLE_SKIP = 60
// Land just inside the next range, as hls.js does.
const HOLE_LANDING = 0.05

/** Where to seek when playback is stuck at a hole in `ranges`: just inside the next range, or `null` if no hole is in reach. */
export function findHoleSkip(ranges: BufferedRanges, currentTime: number): number | null {
  for (const [start, end] of ranges) {
    if (start > currentTime) return start - currentTime <= MAX_HOLE_SKIP ? Math.min(start + HOLE_LANDING, end) : null
    if (end > currentTime + HOLE_STALL_SLACK) return null
  }
  return null
}

/** Span of {@link createBufferLowTracker}; must cover a full HLS burst cycle (B站 lands ~2 s of media every ~2 s, gaps up to ~4 s). */
export const BUFFER_LOW_WINDOW_MS = 5000

/** Sliding minimum of the readings taken within the last `windowMs`. */
export function createSlidingMin(windowMs: number) {
  let samples: Array<{ t: number; value: number }> = []
  return {
    /** Record `value` read at `t` ms; returns the lowest reading within the window. */
    push(t: number, value: number): number {
      samples.push({ t, value })
      while (samples[0].t <= t - windowMs) samples.shift()
      return Math.min(...samples.map(s => s.value))
    },
    reset(): void {
      samples = []
    },
  }
}

/** Sliding minimum of buffer readings, the level speed-ups are judged on (`bufferLow`). */
export function createBufferLowTracker() {
  return createSlidingMin(BUFFER_LOW_WINDOW_MS)
}

/** Options for {@link decidePlaybackRate}. */
export interface RateDecisionOptions {
  /** Lowest `bufferLen` over the last few seconds (default `bufferLen`); speed-ups key off it, so a segment burst can't trigger one. */
  bufferLow?: number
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
  { bufferLow = bufferLen, idleOnly = false, avoidPops = true }: RateDecisionOptions = {}
): number | null {
  if (!isLiveDuration(duration)) return 1

  if (!Number.isFinite(threshold) || threshold <= 0) return null

  // Floor above the slowdown ceiling so an idle dead-band survives (see MIN_STABLE_THRESHOLD).
  const effectiveThreshold = Math.max(threshold, MIN_STABLE_THRESHOLD)
  const idleSlow = avoidPops ? IDLE_SLOW_RATE : 1
  const idleFast = avoidPops ? IDLE_FAST_RATE : 1

  if (idleOnly) return bufferLow > effectiveThreshold ? idleFast : idleSlow

  // Slowdown first: an imminent stall is more user-visible than slightly-high latency.
  for (const [bufThres, rate] of SLOWDOWN_LADDER) {
    if (bufferLen < bufThres) return rate
  }

  const over = bufferLow - effectiveThreshold
  for (const [delta, rate] of SPEEDUP_LADDER) {
    if (over > delta) return rate
  }

  return idleSlow
}
