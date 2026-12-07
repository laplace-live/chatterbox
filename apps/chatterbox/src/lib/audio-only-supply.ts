/** Audio-only stream health: arrival lag and candidate ordering, split out for unit testing. */

import { createSlidingMin } from './auto-seek-rate'

/** How often the arrival lag is sampled; the window and limit were tuned at this cadence. */
export const SUPPLY_CHECK_MS = 2000

/** Span the arrival lag is judged over; at {@link SUPPLY_LAG_LIMIT_S} it flags any stream slower than ~0.99x. */
export const SUPPLY_LAG_WINDOW_MS = 300_000

/** Seconds a stream may fall behind real time before it counts as lagging; healthy FLV on a slow link peaked around 1 s. */
export const SUPPLY_LAG_LIMIT_S = 3

/** Tracks how far a live stream's newest media has fallen behind the wall clock within {@link SUPPLY_LAG_WINDOW_MS}. */
export function createSupplyLagTracker() {
  const lowestLateness = createSlidingMin(SUPPLY_LAG_WINDOW_MS)
  return {
    /** Record the buffered end `mediaEnd` (s) seen at `t` (ms); returns the seconds lost to real time within the window. */
    push(t: number, mediaEnd: number): number {
      const lateness = t / 1000 - mediaEnd
      return lateness - lowestLateness.push(t, lateness)
    },
  }
}

/** File name of a stream URL (`live_<id>_2500.flv`): one transcode, the same on every host and in every API response. */
export function streamName(url: string): string {
  return url.split(/[?#]/)[0].split('/').pop() ?? ''
}

/** One host serving one transcode; unlike the full path, it survives the `/live-bvc/<n>/` segment changing per API call. */
export function streamEdgeKey(url: string): string {
  const host = /^[a-z][a-z\d+.-]*:\/\/([^/?#]+)/i.exec(url)?.[1] ?? ''
  return `${host}/${streamName(url)}`
}

/** Attach order: transcodes not seen lagging first, then the failed edge last within its group; otherwise as given. */
export function orderStreamCandidates(
  urls: readonly string[],
  failedEdgeKey: string | null,
  laggingNames: ReadonlySet<string>
): string[] {
  const rank = (url: string): number =>
    (laggingNames.has(streamName(url)) ? 2 : 0) + (streamEdgeKey(url) === failedEdgeKey ? 1 : 0)
  return [...urls].sort((a, b) => rank(a) - rank(b))
}
