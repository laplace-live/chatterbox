/**
 * Auto-quality: once per page load, switch B站's `livePlayer` to the highest available quality, leaving later manual
 * picks alone. `switchQuality` adapted from c-basalt's `Bilibili 直播自动追帧` (GPL-3.0).
 */

import { unsafeWindow } from '$'
import { appendLog } from './log'
import { getPlayerVideo, type PlayerMountStep, watchPlayerMount } from './player-dom'
import { audioOnlyActive, autoQualityEnabled } from './store'
import { errorMessage, isRecord } from './utils'

// bilibili's page global; narrowed by `isLivePlayer`.
declare global {
  interface Window {
    livePlayer?: unknown
  }
}

/** Retry delay (ms) for the race where `<video>` is mounted but `getPlayerInfo()` isn't populated yet. */
const STATE_LAG_RETRY_MS = 200

/** Max state-lag retries per mount before giving up (likely off-air/private); the observer stays installed. */
const MAX_STATE_LAG_RETRIES = 10

interface PlayerInfo {
  quality?: string | number
  /** Sniffed for the top `qn` rather than assuming 10000, so new tiers (e.g. 高码率 at qn=30000) keep working. */
  qualityCandidates?: Array<{ qn?: string | number } | null>
}

/** Minimal shape of `window.livePlayer` we depend on. */
interface LivePlayerLike {
  getPlayerInfo: () => PlayerInfo | null
  switchQuality: (qn: string) => unknown
}

/** Checks both methods are callable; `getPlayerInfo()`'s result shape is still trusted. */
function isLivePlayer(value: unknown): value is LivePlayerLike {
  return isRecord(value) && typeof value.getPlayerInfo === 'function' && typeof value.switchQuality === 'function'
}

let stopWatching: (() => void) | null = null
let started = false

/** Switch to the top quality once `livePlayer` knows it; 'done' when switched, already at the top, or audio-only. */
function tryApply(): PlayerMountStep {
  // Don't fight the audio-only watchdog; declaring 'done' also avoids re-firing
  // later, by when the user may have manually chosen a quality.
  if (audioOnlyActive.value) return 'done'

  if (!getPlayerVideo()) return 'wait-mount'

  const player = unsafeWindow.livePlayer
  if (!isLivePlayer(player)) return 'wait-state'

  let info: PlayerInfo | null
  try {
    info = player.getPlayerInfo()
  } catch (err) {
    console.warn('[auto-quality] getPlayerInfo threw:', err)
    return 'wait-state'
  }
  if (!info) return 'wait-state'

  const current = Number(info.quality)
  if (!Number.isFinite(current)) return 'wait-state'

  // Empty until the player finishes negotiating quality with the server.
  const candidates = info.qualityCandidates ?? []
  if (candidates.length === 0) return 'wait-state'

  let maxQn = current
  for (const c of candidates) {
    const n = Number(c?.qn)
    if (Number.isFinite(n) && n > maxQn) maxQn = n
  }
  if (maxQn <= current) return 'done'

  try {
    player.switchQuality(String(maxQn))
    appendLog(`📺 已切换至最高画质 qn=${maxQn}（原 qn=${current}）`)
  } catch (err) {
    console.warn('[auto-quality] switchQuality failed:', err)
    appendLog(`⚠️ 切换最高画质失败：${errorMessage(err)}`)
  }
  return 'done'
}

/** Idempotent; reads `autoQualityEnabled` once (not reactively), so toggling it takes effect on the next page load. */
export function startAutoQuality(): void {
  if (started) return
  started = true
  if (!autoQualityEnabled.value) return
  stopWatching = watchPlayerMount(tryApply, STATE_LAG_RETRY_MS, MAX_STATE_LAG_RETRIES)
}

export function stopAutoQuality(): void {
  stopWatching?.()
  stopWatching = null
  // `started` deliberately NOT reset: a remount (e.g. HMR) must not re-fire; a page reload re-arms with fresh state.
}
