/**
 * Audio-only mode, which B站's web player lacks: `stopPlayback()` halts the native HLS pull (`pause()` keeps fetching)
 * while a hidden `<audio>` plays the app API's `only_audio=1` FLV via mpegts.js; `reload()` restores video and quality.
 */

import { effect } from '@preact/signals'
// Type-only: the UMD is lazy-loaded from unpkg onto `window.mpegts`; nothing is bundled.
import type Mpegts from 'mpegts.js'

import { unsafeWindow } from '$'
import { ensureRoomId } from './api'
import {
  createSupplyLagTracker,
  orderStreamCandidates,
  SUPPLY_CHECK_MS,
  SUPPLY_LAG_LIMIT_S,
  streamEdgeKey,
  streamName,
} from './audio-only-supply'
import { applyAudioOnlyVolume } from './audio-only-volume'
import { MPEGTS_CDN_URL } from './const'
import { appendLog } from './log'
import { isTabHidden } from './page-visibility'
import {
  AUDIO_EL_ID,
  getPlayerVideo,
  getStreamingPlayerVideo,
  PLAYER_CONTAINER_SELECTOR,
  resolveLivePlayer,
  watchPlayerMount,
} from './player-dom'
import { audioOnlyActive, audioOnlyMode, audioOnlyMuted, audioOnlyVolume } from './store'
import { errorMessage, isIpHost, isRecord } from './utils'

// Installed by the lazy-loaded UMD; narrowed by `isMpegts`.
declare global {
  interface Window {
    mpegts?: unknown
  }
}

const HTML_FLAG_CLASS = 'lc-audio-only'
const STYLE_ID = 'lc-audio-only-style'

// Stream URLs are signed with ~1h expiry; refresh well before that closes.
const STREAM_REFRESH_MS = 50 * 60 * 1000

// Reconnect backoff after the FLV dies; the last step repeats up to the cap (~8.5 min in total), so an off-air room
// doesn't poll forever.
const STREAM_RECOVERY_DELAYS_MS = [2000, 4000, 8000, 15000, 30000]
const STREAM_RECOVERY_MAX_ATTEMPTS = 20

/** How long the tab must stay hidden before 自适应音频 engages, so a quick glance away keeps video. */
export const AUTO_ENGAGE_DELAY_MS = 3000

// Max wait for the incoming stream to start playing before a swap gives up on overlapping.
const SWAP_TIMEOUT_MS = 10_000

// Hiding the `<video>` also hides the poster it shows after stopPlayback(). B站's streamer cover overlay sits on its own
// layer and would otherwise stay up over the blank player, covering the label.
const STYLE = `
html.${HTML_FLAG_CLASS} ${PLAYER_CONTAINER_SELECTOR} video {
  visibility: hidden;
}

html.${HTML_FLAG_CLASS} ${PLAYER_CONTAINER_SELECTOR} {
  position: relative;
}
html.${HTML_FLAG_CLASS} ${PLAYER_CONTAINER_SELECTOR}::after {
  content: '🎧 LAPLACE Chatterbox - 仅音频模式';
  position: absolute;
  top: 10px;
  right: 10px;
  color: rgba(255, 255, 255, 0.85);
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.4);
  font-size: 16px;
  letter-spacing: 0.5px;
  pointer-events: none;
  z-index: 11;
}

html.${HTML_FLAG_CLASS} .web-player-video-cover-img-wrap {
  display: none !important;
}
`

/** Minimal shape of B站's global `livePlayer` — only the methods we call. */
interface LivePlayerLike {
  getPlayerInfo?: () => { volume?: { value?: number; disabled?: boolean } }
  stopPlayback?: () => unknown
  reload?: () => unknown
  /** Set and save the volume (0–100) to B站's player settings; works while stopped. */
  volume?: (value: number) => unknown
  /** Set and save the mute state to B站's player settings; works while stopped. */
  mute?: (muted: boolean) => unknown
}

/** The page's `livePlayer`, which activity pages keep on the top frame (see `resolveLivePlayer`). */
function getLivePlayer(): LivePlayerLike | null {
  return resolveLivePlayer(unsafeWindow)
}

/**
 * Wait up to 3 s for a `livePlayer` with a callable `stopPlayback` (null if none): a cold-start engage can beat B站
 * installing it, and stopping nothing would double the stream until the watchdog's next tick.
 */
function waitForLivePlayer(): Promise<LivePlayerLike | null> {
  const ready = getLivePlayer()
  if (ready?.stopPlayback) return Promise.resolve(ready)

  return new Promise(resolve => {
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    // `livePlayer` can trail the `<video>` mount by a frame: retry 5 × 100 ms.
    const stopWatching = watchPlayerMount(
      () => {
        if (!getPlayerVideo()) return 'wait-mount'
        const player = getLivePlayer()
        if (!player?.stopPlayback) return 'wait-state'
        clearTimeout(timeoutTimer)
        resolve(player)
        return 'done'
      },
      100,
      5
    )
    timeoutTimer = setTimeout(() => {
      stopWatching()
      resolve(getLivePlayer())
    }, 3000)
  })
}

/** Checks the members `attachMpegtsPlayer` uses. */
function isMpegts(value: unknown): value is typeof Mpegts {
  return isRecord(value) && typeof value.createPlayer === 'function' && isRecord(value.Events)
}

let mpegtsScript: Promise<void> | null = null

/** mpegts.js, injected on first use (not @require'd) so users who never enable audio-only skip the ~120 KB fetch. */
async function loadMpegts(): Promise<typeof Mpegts> {
  if (!isMpegts(unsafeWindow.mpegts)) {
    mpegtsScript ??= new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = MPEGTS_CDN_URL
      // unpkg sends `access-control-allow-origin: *`, so anonymous CORS works.
      script.crossOrigin = 'anonymous'
      script.onload = () => resolve()
      script.onerror = () => reject(new Error(`failed to load script from ${MPEGTS_CDN_URL}`))
      document.head.appendChild(script)
    }).catch((err: unknown) => {
      // Forget the failure so the next call retries.
      mpegtsScript = null
      throw err
    })
    await mpegtsScript
  }
  // Re-checked: `onload` only proves bytes arrived, so an empty-body 200 would otherwise pass.
  const mpegts = unsafeWindow.mpegts
  if (!isMpegts(mpegts)) throw new Error(`script loaded but window.mpegts is missing: ${MPEGTS_CDN_URL}`)
  return mpegts
}

/** Minimal shape of the `getRoomPlayInfo` response fields audio-only reads; list entries can be `null`. */
export interface RoomPlayInfoResponse {
  code?: number
  message?: string
  data?: {
    live_status?: number
    playurl_info?: {
      playurl?: {
        stream?: Array<{
          protocol_name?: string
          format?: Array<{
            format_name?: string
            codec?: Array<{
              is_pushing?: boolean
              base_url?: string
              url_info?: Array<{ host?: string; extra?: string } | null>
            } | null>
          } | null>
        } | null>
      }
    }
  }
}

/** Prioritized HTTPS audio-only FLV URLs from a `getRoomPlayInfo` payload; empty when the room has no playable one. */
export function extractAudioOnlyStreamUrls(data: RoomPlayInfoResponse): string[] {
  // 1 = broadcasting; 0 (off-air) / 2 (carousel) serve no attachable stream.
  if (data.data?.live_status !== 1) return []

  // Prefer FLV — mpegts.js demuxes it directly; HLS would need hls.js.
  // Prefer non-IP hosts across all active codec slots: `*.bilivideo.com` certs omit raw IPs from SANs.
  const hostUrls = new Set<string>()
  const ipUrls = new Set<string>()
  const streams = data.data?.playurl_info?.playurl?.stream ?? []
  for (const stream of streams) {
    if (stream?.protocol_name !== 'http_stream') continue
    for (const format of stream.format ?? []) {
      if (format?.format_name !== 'flv') continue
      for (const codec of format.codec ?? []) {
        // CDN edges strip video tags via ptype=1 even on qn=10000 raw streams; only is_pushing:false marks a dead slot.
        if (!codec?.base_url || !codec.url_info?.length || codec.is_pushing === false) continue

        for (const info of codec.url_info) {
          if (!info?.host) continue
          const bucket = isIpHost(info.host) ? ipUrls : hostUrls
          bucket.add(`${info.host}${codec.base_url}${info.extra ?? ''}`.replace(/^http:\/\//, 'https://'))
        }
      }
    }
  }
  return [...hostUrls, ...ipUrls]
}

/** Query the Android `getRoomPlayInfo` endpoint for audio-only FLV stream candidates. */
async function fetchAudioOnlyStreamUrls(roomId: number): Promise<string[]> {
  // Needs matching mobi_app/platform/appkey/build/device params or bilibili rejects with `argument illegal`.
  const params = new URLSearchParams({
    appkey: 'iVGUTjsxvpLeuDCf',
    build: '6215200',
    c_locale: 'zh_CN',
    channel: 'bili',
    codec: '0,1',
    device: 'android',
    device_name: 'VTR-AL00',
    dolby: '1',
    format: '0,2',
    free_type: '0',
    http: '1',
    mask: '0',
    mobi_app: 'android',
    network: 'wifi',
    no_playurl: '0',
    only_audio: '1',
    only_video: '0',
    platform: 'android',
    play_type: '0',
    protocol: '0,1',
    // Prefer 720p transcode when available; original-only rooms fall back to qn=10000 with ptype=1.
    qn: '250',
    s_locale: 'zh_CN',
    statistics: '{"appId":1,"platform":3,"version":"6.21.5","abtest":""}',
    ts: String(Math.floor(Date.now() / 1000)),
    room_id: String(roomId),
  })
  const url = `https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?${params.toString()}`
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`)
  const data: RoomPlayInfoResponse = await resp.json()

  if (data.code !== 0) throw new Error(`API error code=${data.code} message=${data.message ?? ''}`)
  return extractAudioOnlyStreamUrls(data)
}

let audioEl: HTMLAudioElement | null = null
let mpegtsPlayer: Mpegts.Player | null = null
let streamRefreshTimer: ReturnType<typeof setTimeout> | undefined
let streamRecoveryTimer: ReturnType<typeof setTimeout> | undefined
/** Consecutive reconnect attempts since the last time the stream was actually flowing. */
let streamRecoveryAttempts = 0
let watchdogTimer: ReturnType<typeof setInterval> | undefined
/** Bumped on every (re)engagement; async work from an older gen short-circuits after a bump. */
let engagementGen = 0
/** Ours is the live source: stopPlayback ran, no reload yet. `mpegtsPlayer` also exists mid-preroll and mid-handoff. */
let nativePlayerStopped = false
/** Our stream is warming up silently beside the still-playing native player (before the engage swap). */
let prerolling = false
/** In-flight hand-back to the native player; settles once ours is dropped. */
let handoff: Promise<void> | null = null
let lastAttachError: string | null = null
/** `streamEdgeKey` of the last stream that dropped mid-play; tried last on reconnect. */
let lastFailedStreamKey: string | null = null
let supplyCheckTimer: ReturnType<typeof setInterval> | undefined
/** Transcodes (`streamName`) seen falling behind real time this engagement; tried last from then on. */
const laggingStreamNames = new Set<string>()

/** Stop every timer that acts on the stream or the native player; the stream itself keeps playing. */
function clearPipelineTimers(): void {
  clearInterval(watchdogTimer)
  clearTimeout(streamRefreshTimer)
  clearTimeout(streamRecoveryTimer)
  clearInterval(supplyCheckTimer)
}

/**
 * Re-stop the native player whenever something restarts it (e.g. BLTH's SwitchLiveStreamQuality), else video and audio
 * stream at once. 1.5 s: slow enough not to fight a one-shot auto-quality cycle, fast enough to cut doubling short.
 */
function startWatchdog(): void {
  clearInterval(watchdogTimer)
  watchdogTimer = setInterval(() => {
    if (!audioOnlyActive.value || !getStreamingPlayerVideo()) return
    try {
      getLivePlayer()?.stopPlayback?.()
      // In the cold-start race this is the call that actually halts the player; without the flag the first disengage
      // would skip reload() and leave a frozen poster.
      nativePlayerStopped = true
    } catch (err) {
      console.warn('[audio-only] watchdog stopPlayback failed:', err)
    }
  }, 1500)
}

/** Seed the audio-only volume/mute from the native player; run before stopPlayback, which nulls `getPlayerInfo()`. */
function captureNativeVolume(): void {
  const info = getLivePlayer()?.getPlayerInfo?.()
  const v = info?.volume?.value
  if (typeof v === 'number' && Number.isFinite(v)) {
    audioOnlyVolume.value = Math.max(0, Math.min(1, v / 100))
  } else {
    // getPlayerInfo() isn't wired yet (cold start with audio-only persisted): read the bare `<video>`, mute included.
    const ve = getPlayerVideo()
    if (ve) {
      if (Number.isFinite(ve.volume)) audioOnlyVolume.value = ve.volume
      audioOnlyMuted.value = ve.muted
    }
  }
  const muted = info?.volume?.disabled
  if (typeof muted === 'boolean') audioOnlyMuted.value = muted
}

/**
 * Save the audio-only volume/mute into B站's player settings, which the next page load starts
 * from (and `captureNativeVolume` reads back). Call on user changes only.
 */
export function persistAudioOnlyVolume(): void {
  const player = getLivePlayer()
  try {
    player?.volume?.(Math.round(audioOnlyVolume.value * 100))
    player?.mute?.(audioOnlyMuted.value)
  } catch (err) {
    console.warn('[audio-only] saving volume failed:', err)
  }
}

/** Push the volume/mute signals onto the `<audio>`, reading both first so the effect subscribes before it exists. */
function syncVolumeToAudioEl(): void {
  const volume = audioOnlyVolume.value
  const muted = audioOnlyMuted.value
  if (!audioEl) return
  applyAudioOnlyVolume(audioEl, volume, muted, prerolling)
}

/** Resolve once the reloaded native player streams and plays (not stalled or paused), or after `SWAP_TIMEOUT_MS`. */
function waitForNativePlayback(): Promise<void> {
  return new Promise(resolve => {
    // `playing` doesn't bubble, but a capture listener still sees it, even on the fresh `<video>` reload() mounts.
    const onPlaying = (): void => {
      const v = getStreamingPlayerVideo()
      if (!v || v.paused || v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return
      document.removeEventListener('playing', onPlaying, true)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      document.removeEventListener('playing', onPlaying, true)
      resolve()
    }, SWAP_TIMEOUT_MS)
    document.addEventListener('playing', onPlaying, true)
  })
}

/**
 * Keep ours audible until the reloaded native player plays, then drop it and carry its level over (covers a level
 * `persistAudioOnlyVolume` couldn't save). Always runs to completion: a re-engage meanwhile waits on `handoff`.
 */
async function handOffToNativePlayer(volume: number, muted: boolean): Promise<void> {
  await waitForNativePlayback()
  destroyAudioPipeline()
  handoff = null
  const v = getPlayerVideo()
  if (!v) return
  v.volume = Math.max(0, Math.min(1, volume))
  v.muted = muted
}

/** Stop, unload, detach, and destroy the active `mpegts.js` player instance, ending its supply check. */
function destroyMpegtsPlayer(): void {
  clearInterval(supplyCheckTimer)
  const player = mpegtsPlayer
  if (!player) return
  mpegtsPlayer = null
  // Step by step, so one that throws can't leak the rest into the next enable.
  for (const step of [player.pause, player.unload, player.detachMediaElement, player.destroy]) {
    try {
      step.call(player)
    } catch {}
  }
}

/** Tear down the audio pipeline; idempotent. */
function destroyAudioPipeline(): void {
  clearPipelineTimers()
  destroyMpegtsPlayer()
  if (audioEl) {
    audioEl.pause()
    audioEl.removeAttribute('src')
    audioEl.remove()
    audioEl = null
  }
  prerolling = false
}

/**
 * Reconnect after the FLV stream ends or errors, on a bounded backoff. `isLive` disables mpegts.js's own retry (it
 * escalates EARLY_EOF straight to UNRECOVERABLE_EARLY_EOF), so without this a stream restart is terminal.
 */
function scheduleStreamRecovery(roomId: number, gen: number, reason: string): void {
  if (gen !== engagementGen || !audioOnlyActive.value) return
  // Still prerolling: pausing rejects the pending play(), so the engage fails fast and video keeps playing.
  if (prerolling) {
    audioEl?.pause()
    return
  }
  clearTimeout(streamRecoveryTimer)
  clearInterval(supplyCheckTimer)

  if (streamRecoveryAttempts >= STREAM_RECOVERY_MAX_ATTEMPTS) {
    appendLog(
      `⚠️ 仅音频流已中断（${reason}），重连 ${STREAM_RECOVERY_MAX_ATTEMPTS} 次均失败，请手动关闭并重新开启仅音频模式`
    )
    return
  }
  const delay = STREAM_RECOVERY_DELAYS_MS[Math.min(streamRecoveryAttempts, STREAM_RECOVERY_DELAYS_MS.length - 1)]
  streamRecoveryAttempts++
  appendLog(
    `⚠️ 仅音频流已中断（${reason}），${Math.round(delay / 1000)} 秒后进行第 ${streamRecoveryAttempts}/${STREAM_RECOVERY_MAX_ATTEMPTS} 次重连…`
  )

  streamRecoveryTimer = setTimeout(() => {
    if (gen !== engagementGen || !audioOnlyActive.value) return
    void refreshStream(roomId, gen)
  }, delay)
}

/**
 * Build the hidden `<audio>` + mpegts player for a single stream URL.
 * Resolves true once audio is actually playing, false if startup fails or times out.
 */
async function attachMpegtsPlayer(
  url: string,
  mpegts: typeof Mpegts,
  roomId: number,
  gen: number,
  timeoutMs: number
): Promise<boolean> {
  // A fresh attach supersedes any pending reconnect.
  clearTimeout(streamRecoveryTimer)

  if (!audioEl) {
    audioEl = document.createElement('audio')
    audioEl.id = AUDIO_EL_ID
    // `display: none` also drops it from tab order.
    audioEl.style.display = 'none'
    syncVolumeToAudioEl()
    document.body.appendChild(audioEl)
  } else {
    destroyMpegtsPlayer()
  }

  const player = mpegts.createPlayer({
    type: 'flv',
    isLive: true,
    hasVideo: false,
    hasAudio: true,
    url,
  })
  mpegtsPlayer = player
  let settling = true
  let attachFailed = false

  const onStreamEnd = (reason: string): void => {
    if (settling) {
      lastAttachError = reason
      attachFailed = true
      audioEl?.pause()
      return
    }
    lastFailedStreamKey = streamEdgeKey(url)
    scheduleStreamRecovery(roomId, gen, reason)
  }

  // Bound before load(): mpegts.js's `events` polyfill throws "Unhandled error." on an ERROR nobody listens to.
  // LOADING_COMPLETE catches a clean live EOF, which ends playback with no error at all.
  player.on(mpegts.Events.ERROR, (type: string, detail: string) => {
    if (player !== mpegtsPlayer) return
    console.warn('[audio-only] mpegts error:', type, detail)
    onStreamEnd(detail || type || '未知错误')
  })
  player.on(mpegts.Events.LOADING_COMPLETE, () => {
    if (player !== mpegtsPlayer) return
    onStreamEnd('直播流已结束')
  })
  // Data is flowing again — clear the backoff so a later drop gets a full ladder.
  player.on(mpegts.Events.MEDIA_INFO, () => {
    if (player !== mpegtsPlayer) return
    streamRecoveryAttempts = 0
  })

  player.attachMediaElement(audioEl)
  player.load()

  syncVolumeToAudioEl()

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined
  try {
    const playing = attachFailed
      ? false
      : await Promise.race([
          audioEl.play().then(
            () => !attachFailed,
            err => {
              // AbortError = we paused or tore it down mid-attach on purpose.
              if (!(err instanceof DOMException && err.name === 'AbortError')) {
                console.warn('[audio-only] autoplay blocked or play() failed:', err)
              }
              return false
            }
          ),
          new Promise<boolean>(resolve => {
            timeoutTimer = setTimeout(() => {
              if (player === mpegtsPlayer) audioEl?.pause()
              resolve(false)
            }, timeoutMs)
          }),
        ])
    if (!playing && player === mpegtsPlayer) destroyMpegtsPlayer()
    return playing
  } finally {
    settling = false
    clearTimeout(timeoutTimer)
  }
}

/** Try candidate stream URLs in order within `SWAP_TIMEOUT_MS`, then supply-check the one that plays. */
async function attachFirstPlayableStream(
  urls: readonly string[],
  mpegts: typeof Mpegts,
  roomId: number,
  gen: number
): Promise<boolean> {
  lastAttachError = null
  const orderedUrls = orderStreamCandidates(urls, lastFailedStreamKey, laggingStreamNames)
  const deadline = Date.now() + SWAP_TIMEOUT_MS
  // Callers check `gen` right before calling, and it's rechecked after every await.
  for (let i = 0; i < orderedUrls.length; i++) {
    const remainingBudget = Math.max(0, deadline - Date.now())
    const attemptTimeout = Math.ceil(remainingBudget / (orderedUrls.length - i))
    if (attemptTimeout <= 0) return false
    const playing = await attachMpegtsPlayer(orderedUrls[i], mpegts, roomId, gen, attemptTimeout)
    if (gen !== engagementGen) return false
    if (playing) {
      startSupplyCheck(orderedUrls[i], urls, roomId, gen)
      return true
    }
  }
  return false
}

/** Swap transcodes once the playing one falls behind real time, which drains the buffer into auto-seek's slowdowns. */
function startSupplyCheck(url: string, candidates: readonly string[], roomId: number, gen: number): void {
  clearInterval(supplyCheckTimer)
  const name = streamName(url)
  // Already known to lag: it only got picked because nothing better started.
  if (laggingStreamNames.has(name)) return
  const supplyLag = createSupplyLagTracker()
  supplyCheckTimer = setInterval(() => {
    if (gen !== engagementGen || !audioEl) return
    const buffered = audioEl.buffered
    if (buffered.length === 0) return
    const lag = supplyLag.push(performance.now(), buffered.end(buffered.length - 1))
    if (lag < SUPPLY_LAG_LIMIT_S) return
    clearInterval(supplyCheckTimer)
    laggingStreamNames.add(name)
    const behind = `⚠️ 仅音频流跟不上直播（已落后 ${lag.toFixed(1)} 秒）`
    if (candidates.every(u => laggingStreamNames.has(streamName(u)))) {
      appendLog(`${behind}，没有其他音频流可切换`)
      return
    }
    appendLog(`${behind}，正在切换到其他音频流…`)
    void refreshStream(roomId, gen, true)
  }, SUPPLY_CHECK_MS)
}

/** Schedule the periodic signed-URL refresh timer before the current stream URL expires. */
function scheduleStreamRefresh(roomId: number, gen: number): void {
  clearTimeout(streamRefreshTimer)
  streamRefreshTimer = setTimeout(() => {
    if (gen !== engagementGen || !audioOnlyActive.value) return
    void refreshStream(roomId, gen)
  }, STREAM_REFRESH_MS)
}

/**
 * Re-fetch stream candidates and re-attach `mpegts.js` for periodic refresh, stream recovery or a lag switch.
 * `urgent` failures retry on the reconnect ladder instead of the refresh cadence: the stream being replaced is behind.
 */
async function refreshStream(roomId: number, gen: number, urgent = false): Promise<void> {
  try {
    const [urls, mpegts] = await Promise.all([fetchAudioOnlyStreamUrls(roomId), loadMpegts()])
    if (gen !== engagementGen) return
    if (urls.length === 0) {
      // Mid-reconnect or mid-switch, a stream that's briefly down is one failed attempt, not the end of the ladder.
      if (urgent || streamRecoveryAttempts > 0) scheduleStreamRecovery(roomId, gen, '直播流暂不可用')
      else appendLog('⚠️ 仅音频流刷新失败：直播间未在直播')
      return
    }
    const playing = await attachFirstPlayableStream(urls, mpegts, roomId, gen)
    if (gen !== engagementGen) return
    if (!playing) {
      scheduleStreamRecovery(roomId, gen, lastAttachError ?? '直播流连接失败')
      return
    }
    scheduleStreamRefresh(roomId, gen)
  } catch (err) {
    if (gen !== engagementGen) return
    const msg = errorMessage(err)
    // Mid-reconnect or mid-switch, stay on the backoff ladder (it logs the reason); otherwise
    // retry on the refresh cadence so transient errors don't kill the mode.
    if (urgent || streamRecoveryAttempts > 0) {
      scheduleStreamRecovery(roomId, gen, msg)
    } else {
      appendLog(`⚠️ 仅音频流刷新失败：${msg}`)
      scheduleStreamRefresh(roomId, gen)
    }
  }
}

/**
 * Preroll our stream silently beside the native player, then stop the native HLS pull once ours plays. Throws on
 * failure (native playback never stopped); the caller bumps `gen` first so its `catch` can spot a superseded attempt.
 */
async function engageAudioOnly(gen: number): Promise<void> {
  // Mid-handoff: let the native player take over first, then preroll beside it as usual.
  if (handoff) await handoff
  if (gen !== engagementGen) return

  const roomId = await ensureRoomId()
  if (gen !== engagementGen) return

  const [urls, mpegts] = await Promise.all([fetchAudioOnlyStreamUrls(roomId), loadMpegts()])
  if (gen !== engagementGen) return

  if (urls.length === 0) throw new Error('该直播间未提供仅音频流（可能未开播或推流中断）')

  const player = await waitForLivePlayer()
  if (gen !== engagementGen) return

  // After the wait so getPlayerInfo() has data.
  captureNativeVolume()

  // Fresh engage, not a reconnect — start the backoff ladder from the top.
  streamRecoveryAttempts = 0
  lastFailedStreamKey = null
  laggingStreamNames.clear()
  prerolling = true
  const playing = await attachFirstPlayableStream(urls, mpegts, roomId, gen)
  // Superseded mid-preroll: that disengage tore ours down and a newer engage may own the handles, so leave them be.
  if (gen !== engagementGen) return
  if (!playing) throw new Error('仅音频流未能开始播放')

  // Swap in one task: stop the native pull, then unsilence ours. Without a player (deleted room, extreme cold start)
  // the watchdog stays the safety net and sets the flag if it stops one later.
  if (player?.stopPlayback) {
    try {
      player.stopPlayback()
      nativePlayerStopped = true
    } catch (err) {
      console.warn('[audio-only] stopPlayback failed:', err)
    }
  }
  prerolling = false
  syncVolumeToAudioEl()

  startWatchdog()
  scheduleStreamRefresh(roomId, gen)
  appendLog(audioOnlyMode.value === 'auto' ? '🎧 页面在后台，已自动切换为仅音频' : '🎧 已开启仅音频模式')
}

/**
 * Disengage: reload() the native player (which restores the prior quality on its own) and hand off once it plays.
 * Silent when nothing is engaged, and must run even then to cancel a partial engage (see `applyAudioOnlyActive`).
 */
function disengageAudioOnly(): void {
  const hadPipeline = mpegtsPlayer !== null || nativePlayerStopped

  // Bump even on the no-op path so a racing engage can't pass an old gen check.
  engagementGen++
  // The in-flight handoff already lands on video, gaplessly.
  if (handoff) return

  // `nativePlayerStopped` decides the reload, not `mpegtsPlayer`: a prerolling pipeline exists while the native plays.
  const player = getLivePlayer()
  if (!nativePlayerStopped || !player?.reload) {
    destroyAudioPipeline()
    nativePlayerStopped = false
    if (hadPipeline) appendLog('🎬 已关闭仅音频模式')
    return
  }
  nativePlayerStopped = false
  // Ours stays audible until the native player plays; nothing may fight the reload meanwhile.
  clearPipelineTimers()
  try {
    player.reload()
  } catch (err) {
    console.warn('[audio-only] reload failed:', err)
    destroyAudioPipeline()
    appendLog('⚠️ 恢复直播失败，请刷新页面')
    return
  }
  appendLog('🎬 已关闭仅音频模式，正在恢复直播')
  // Snapshot the level now so a later signal can't shift what we carry.
  handoff = handOffToNativePlayer(audioOnlyVolume.value, audioOnlyMuted.value)
}

// Applied in a macrotask: appendLog called synchronously from the signal effect trips @preact/signals "Cycle detected".
let pendingApplyTimer: ReturnType<typeof setTimeout> | undefined

function applyAudioOnlyActive(active: boolean): void {
  ensureStyleEl()
  document.documentElement.classList.toggle(HTML_FLAG_CLASS, active)

  clearTimeout(pendingApplyTimer)
  pendingApplyTimer = setTimeout(async () => {
    // Re-read so a rapid toggle before this macrotask lands on latest intent.
    const desired = audioOnlyActive.value
    // Set only once an engage starts, so the catch can tell "this engage failed" from a disengage failure.
    let engageGen: number | null = null
    try {
      if (desired) {
        // Already live; a pipeline mid-handoff or mid-preroll doesn't count and re-engages.
        if (mpegtsPlayer && nativePlayerStopped) return
        engageGen = ++engagementGen
        await engageAudioOnly(engageGen)
      } else {
        // Always disengage, even with no visible pipeline: the `engagementGen` bump cancels an in-flight engage.
        disengageAudioOnly()
      }
    } catch (err) {
      // A newer engage/disengage superseded this one and now owns the pipeline and the signals, so tearing down
      // would kill a live session; the current attempt reports its own outcome.
      if (engageGen !== null && engageGen !== engagementGen) {
        console.warn('[audio-only] ignoring stale engage failure:', err)
        return
      }
      console.warn('[audio-only] apply failed:', err)
      appendLog(`⚠️ 仅音频模式启动失败：${errorMessage(err)}`)
      // Reload only if we actually stopped the player, else a pre-stopPlayback failure would interrupt good video.
      destroyAudioPipeline()
      if (nativePlayerStopped) {
        nativePlayerStopped = false
        try {
          getLivePlayer()?.reload?.()
        } catch {}
      }
      // Revert to video; the effect re-run strips the hide-video class instead of stranding a blank frame.
      // 仅音频 drops back to 视频; 自适应音频 stays armed and retries on the next hide.
      if (audioOnlyMode.value === 'on') audioOnlyMode.value = 'off'
      audioOnlyActive.value = false
    }
  }, 0)
}

function ensureStyleEl(): void {
  if (document.getElementById(STYLE_ID)) return
  const el = document.createElement('style')
  el.id = STYLE_ID
  el.textContent = STYLE
  document.head.appendChild(el)
}

let autoEngageTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Derive `audioOnlyActive` from `audioOnlyMode`: 'auto' engages once the tab has stayed hidden
 * for `AUTO_ENGAGE_DELAY_MS` and drops back the moment it's visible.
 */
function syncAudioOnlyActive(): void {
  clearTimeout(autoEngageTimer)
  const mode = audioOnlyMode.value
  if (mode === 'auto' && isTabHidden()) {
    autoEngageTimer = setTimeout(() => {
      // PiP keeps the video on screen even though the tab is hidden.
      if (!document.pictureInPictureElement) audioOnlyActive.value = true
    }, AUTO_ENGAGE_DELAY_MS)
    return
  }
  audioOnlyActive.value = mode === 'on'
}

let effectDisposers: Array<() => void> = []

/** Wire up audio-only (stylesheet, effects, pipeline) once from `app-room.tsx`; idempotent. */
export function startAudioOnly(): void {
  if (effectDisposers.length > 0) return
  document.addEventListener('visibilitychange', syncAudioOnlyActive)
  // Derivation first so the state effect's initial run (which injects the stylesheet) already sees it.
  effectDisposers = [
    effect(syncAudioOnlyActive),
    effect(() => applyAudioOnlyActive(audioOnlyActive.value)),
    effect(syncVolumeToAudioEl),
  ]
}

/** Tear down all audio-only effects, timers, and pipeline state on unmount. */
export function stopAudioOnly(): void {
  engagementGen++
  for (const dispose of effectDisposers) dispose()
  effectDisposers = []
  document.removeEventListener('visibilitychange', syncAudioOnlyActive)
  clearTimeout(autoEngageTimer)
  clearTimeout(pendingApplyTimer)
  destroyAudioPipeline()
  lastFailedStreamKey = null
  laggingStreamNames.clear()
  // Clear so a later `startAudioOnly()` (HMR remount) doesn't owe a reload.
  nativePlayerStopped = false
  document.documentElement.classList.remove(HTML_FLAG_CLASS)
  document.getElementById(STYLE_ID)?.remove()
}
