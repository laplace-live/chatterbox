// Rolling 30 s room chat-velocity (CPM) tracker and stealth-cooldown formula, shared by Auto Blend and AI Chat.

const CPM_WINDOW_SEC = 30
// Extrapolation floor: caps absurd CPMs from a fresh tracker (one msg 100 ms in → 600/min).
const CPM_MIN_WINDOW_MS = 2000

export interface StealthCooldownBounds {
  floorSec: number
  ceilingSec: number
  /** Roughly `stealthK / 60` other messages land between sends at any chat speed. */
  stealthK: number
}

export interface CpmTracker {
  record(now: number): void
  getCpm(now: number): number
  clear(): void
}

/** Rolling 30 s chats-per-minute tracker; callers pass `now` explicitly so tests control the clock. */
export function createCpmTracker(): CpmTracker {
  const timestamps: number[] = []
  const prune = (now: number) => {
    const cutoff = now - CPM_WINDOW_SEC * 1000
    let stale = 0
    while (stale < timestamps.length && timestamps[stale] < cutoff) stale++
    if (stale > 0) timestamps.splice(0, stale)
  }
  return {
    record(now) {
      prune(now)
      timestamps.push(now)
    },
    getCpm(now) {
      prune(now)
      const n = timestamps.length
      if (n === 0) return 0
      const windowMs = Math.max(CPM_MIN_WINDOW_MS, Math.min(now - timestamps[0], CPM_WINDOW_SEC * 1000))
      return Math.round((n * 60_000) / windowMs)
    },
    clear() {
      timestamps.length = 0
    },
  }
}

/** Cooldown (sec) derived from `cpm`, clamped to `[floorSec, ceilingSec]` (`cpm <= 0` → `ceilingSec`). */
export function calcAutoCooldownSec(cpm: number, bounds: StealthCooldownBounds): number {
  if (cpm <= 0) return bounds.ceilingSec
  return Math.min(bounds.ceilingSec, Math.max(bounds.floorSec, Math.round(bounds.stealthK / cpm)))
}
