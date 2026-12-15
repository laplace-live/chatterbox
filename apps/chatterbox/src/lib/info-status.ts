/** Status bar info-item data from Laplace workers; cached per uid for the page lifetime, never persisted (stale data misleads across days). */

import type { LaplaceInternal } from '@laplace.live/internal'
import { type Signal, signal } from '@preact/signals'

import { BASE_URL } from './const'
import { errorMessage } from './utils'

export type FertilityData = LaplaceInternal.HTTPS.Workers.FertilityUserResponse
export type BilibiliUserData = LaplaceInternal.HTTPS.Workers.BilibiliUser

/** Uid currently being displayed by the info items (null until resolved). */
export const infoCurrentUid = signal<number | null>(null)

/**
 * Opus-page provenance for the 魔法期 "贡献数据" link; null off `/opus/*`. `source` is the permalink; `date` is the
 * publish date (`YYYY-MM-DD`, null if the SSR snapshot carried no usable timestamp).
 */
export const infoOpusMeta = signal<{ source: string; date: string | null } | null>(null)

/** One worker record for the displayed uid. */
export interface InfoResource<T> {
  data: Signal<T | null>
  loading: Signal<boolean>
  error: Signal<string | null>
  /** Load `uid`'s record; safe to call repeatedly (deduped), no-op when null. */
  ensure: (uid: number | null) => void
}

/** Fetcher for `${baseUrl}/${uid}`; a 404 is cached as `null` ("no data"), not reported as a failure. */
function createInfoResource<T>(baseUrl: string): InfoResource<T> {
  const data = signal<T | null>(null)
  const loading = signal(false)
  const error = signal<string | null>(null)
  const cache = new Map<number, T | null>()
  const inFlight = new Set<number>()

  async function load(uid: number): Promise<void> {
    try {
      const resp = await fetch(`${baseUrl}/${uid}`)
      if (!resp.ok && resp.status !== 404) throw new Error(`HTTP ${resp.status}: ${resp.statusText}`)
      const json: T | null = resp.ok ? await resp.json() : null
      cache.set(uid, json)
      data.value = json
    } catch (err) {
      error.value = errorMessage(err)
      data.value = null
    } finally {
      loading.value = false
      inFlight.delete(uid)
    }
  }

  return {
    data,
    loading,
    error,
    ensure(uid) {
      if (uid === null) return
      // `has` not truthy-`get`, so a cached `null` (404) also short-circuits.
      if (cache.has(uid)) {
        data.value = cache.get(uid) ?? null
        return
      }
      if (inFlight.has(uid)) return
      loading.value = true
      error.value = null
      // Mark right before `load`: a synchronously throwing fetch runs its `finally` (the unmark) before it returns.
      inFlight.add(uid)
      void load(uid)
    },
  }
}

/** 魔法期 record. */
export const fertilityInfo = createInfoResource<FertilityData>(BASE_URL.LAPLACE_FERTILITY)

/** BilibiliUser record behind both 公会 and MCN. */
export const bilibiliUserInfo = createInfoResource<BilibiliUserData>(BASE_URL.LAPLACE_BILIBILI_USER)

interface FertilityDisplay {
  label: string
  emoji: string
  color: string
  bg: string
}

/** Chip look per 魔法期 status; colors lifted from the reference Greasemonkey scripts. */
export const FERTILITY_DISPLAY: Record<FertilityData['status'], FertilityDisplay> = {
  menstruating: { label: '魔法期', emoji: '🩸', color: '#e74c3c', bg: 'rgba(231,76,60,.15)' },
  ovulating: { label: '排卵期', emoji: '🥚', color: '#f39c12', bg: 'rgba(243,156,18,.15)' },
  fertile: { label: '易孕期', emoji: '🌸', color: '#e91e63', bg: 'rgba(233,30,99,.15)' },
  normal: { label: '安全期', emoji: '💚', color: '#2ecc71', bg: 'rgba(46,204,113,.15)' },
}

/** Whether the status is projected from a stale observation (shown as 推测) rather than observed. */
export function isFertilityProjected(data: FertilityData): boolean {
  return data.cyclesElapsedSinceObservation > 0
}
