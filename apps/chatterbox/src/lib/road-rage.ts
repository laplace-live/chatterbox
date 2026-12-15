import { signal } from '@preact/signals'

import { ROAD_RAGE_WINDOW_MS } from './const'
import { insertRandomChar } from './utils'

interface RoadRageSend {
  original: string
  /** Slot the dedup char went into, so the next repeat avoids it. */
  index: number | undefined
}

/** Bumped on every state change so previews re-run inside `computed`s. */
const stateVersion = signal(0)
let lastDelivered: (RoadRageSend & { at: number }) | null = null
let inflightSends: RoadRageSend[] = []
let pendingRoadRage: { key: string; text: string; index: number } | null = null
let expireTimer: ReturnType<typeof setTimeout> | undefined

/** Clear tracked repeat state and cancel any pending expiry timer. */
export function resetRoadRageState(): void {
  clearTimeout(expireTimer)
  expireTimer = undefined
  lastDelivered = null
  inflightSends = []
  pendingRoadRage = null
  stateVersion.value++
}

/** Reset state once {@link ROAD_RAGE_WINDOW_MS} has passed since the last delivered send; any new send cancels it. */
function scheduleRoadRageExpiry(now: number): void {
  clearTimeout(expireTimer)
  expireTimer = undefined
  if (inflightSends.length > 0 || !lastDelivered) return
  const remaining = ROAD_RAGE_WINDOW_MS - (now - lastDelivered.at)
  if (remaining <= 0) resetRoadRageState()
  else expireTimer = setTimeout(resetRoadRageState, remaining)
}

/** Latest in-flight send, else the last delivered one within {@link ROAD_RAGE_WINDOW_MS}, if `original` repeats it. */
function repeatBaseline(original: string, now: number): RoadRageSend | null {
  const recent = lastDelivered && now - lastDelivered.at < ROAD_RAGE_WINDOW_MS ? lastDelivered : null
  const baseline = inflightSends.at(-1) ?? recent
  return baseline?.original === original ? baseline : null
}

/** Insert `char` at a random emote-safe slot in `processed`, caching the choice for identical inputs. */
function resolveRoadRage(original: string, processed: string, char: string, avoidIndex: number | undefined) {
  const key = `${original}\0${processed}\0${char}\0${avoidIndex ?? ''}`
  if (pendingRoadRage?.key !== key) pendingRoadRage = { key, ...insertRandomChar(processed, char, avoidIndex) }
  return pendingRoadRage
}

/** Previews the post-dedup text when Road Rage is active and `original` repeats within {@link ROAD_RAGE_WINDOW_MS}. */
export function previewRoadRageText(
  original: string,
  processed: string,
  char: string,
  enabled: boolean,
  now = Date.now()
): string {
  void stateVersion.value
  const baseline = enabled && original ? repeatBaseline(original, now) : null
  return baseline ? resolveRoadRage(original, processed, char, baseline.index).text : processed
}

/**
 * Applies Road Rage dedup to an outbound manual send when `original` repeats within {@link ROAD_RAGE_WINDOW_MS}.
 * Call `settle(delivered, now)` exactly once when delivery finishes so the 5s window starts at actual POST completion.
 */
export function applyRoadRageOnSend(opts: {
  original: string
  processed: string
  char: string
  enabled: boolean
  isEmote: boolean
  now?: number
}): { text: string; roadRaged: boolean; settle: (delivered: boolean, completedAt?: number) => void } {
  const { original, processed, char, enabled, isEmote, now = Date.now() } = opts
  const baseline = !isEmote && enabled ? repeatBaseline(original, now) : null
  const resolved = baseline ? resolveRoadRage(original, processed, char, baseline.index) : null

  pendingRoadRage = null
  clearTimeout(expireTimer)
  expireTimer = undefined
  const send: RoadRageSend = { original, index: resolved?.index }
  inflightSends.push(send)
  stateVersion.value++

  const settle = (delivered: boolean, completedAt = Date.now()): void => {
    inflightSends = inflightSends.filter(item => item !== send)
    pendingRoadRage = null
    if (delivered) lastDelivered = { ...send, at: completedAt }
    scheduleRoadRageExpiry(completedAt)
    stateVersion.value++
  }

  return { text: resolved?.text ?? processed, roadRaged: resolved !== null, settle }
}
