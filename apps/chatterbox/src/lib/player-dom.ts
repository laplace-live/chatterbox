/** Single source of truth for reaching into bilibili's native live player and audio-only DOM. */

import { isRecord } from './utils'

/** bilibili's live player container. */
export const PLAYER_CONTAINER_SELECTOR = '#live-player'

/** The player's `<video>`; its presence also proxies "player bundle initialised". */
export const PLAYER_VIDEO_SELECTOR = `${PLAYER_CONTAINER_SELECTOR} video`

/** The player's top-left watermark overlay: B站 logo plus the viewer's UID. */
export const PLAYER_WATERMARK_SELECTOR = `${PLAYER_CONTAINER_SELECTOR} .web-player-icon-roomStatus`

/** Hidden `<audio>` mounted by audio-only mode; recreated across refresh/disengage cycles. */
export const AUDIO_EL_ID = 'lc-audio-only-stream'

/** Marks `#lc-audio-only-stream` while silenced (`volume = 0`) during FLV autoplay preroll. */
export const AUDIO_PREROLLING_ATTR = 'data-lc-prerolling'

/** The active audio-only `<audio>` element, or `null` when none is mounted. */
export function getAudioOnlyElement(): HTMLAudioElement | null {
  const el = document.getElementById(AUDIO_EL_ID)
  // A tagName check doesn't narrow; `instanceof` would reject the plain-object DOM stand-ins tests use.
  return el?.tagName.toUpperCase() === 'AUDIO' ? (el as HTMLAudioElement) : null
}

/** The native player's `<video>` element, or `null` when not mounted. */
export function getPlayerVideo(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>(PLAYER_VIDEO_SELECTOR)
}

/**
 * Whether bilibili's native player is pulling the live stream: a MediaSource `blob:` src, not the poster `.mp4` that
 * `stopPlayback()` leaves or a reset element's empty src.
 */
export function isNativePlayerStreaming(video: Pick<HTMLVideoElement, 'src'>): boolean {
  return video.src.startsWith('blob:')
}

/** The native player's `<video>` while it streams the room, else `null`. */
export function getStreamingPlayerVideo(): HTMLVideoElement | null {
  const video = getPlayerVideo()
  return video && isNativePlayerStreaming(video) ? video : null
}

/** A {@link watchPlayerMount} step's outcome. */
export type PlayerMountStep =
  | 'done' // stop watching
  | 'wait-state' // `<video>` is mounted but `livePlayer` state lags behind it: retry shortly
  | 'wait-mount' // no `<video>` yet: wait for the next DOM mutation

/**
 * Run `step` whenever the player `<video>` is mounted (checked now and on each DOM mutation), retrying 'wait-state'
 * every `retryMs` up to `maxRetries` times per check since another mutation may never come. Stops after 'done'.
 * @returns A function that stops watching.
 */
export function watchPlayerMount(step: () => PlayerMountStep, retryMs: number, maxRetries: number): () => void {
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retries = 0
  const stop = (): void => {
    observer.disconnect()
    clearTimeout(retryTimer)
    retryTimer = undefined
  }
  const attempt = (): void => {
    const result = step()
    if (result === 'done') stop()
    else if (result === 'wait-state' && retryTimer === undefined && retries < maxRetries) {
      retries++
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        attempt()
      }, retryMs)
    }
  }
  const onMutation = (): void => {
    if (!getPlayerVideo()) return
    retries = 0
    attempt()
  }
  // Document-wide since the SPA may render the player anywhere; the `<video>` query is the real (cheap) filter.
  const observer = new MutationObserver(onMutation)
  observer.observe(document.documentElement, { childList: true, subtree: true })
  onMutation()
  return stop
}

/** The slice of a frame `window` that {@link resolveLivePlayer} reads. */
interface PlayerFrame {
  livePlayer?: unknown
  parent?: PlayerFrame
}

/**
 * The first `livePlayer` with a callable `stopPlayback` up the frame chain from `start`: activity pages (e.g. KPL
 * rooms) run the room in a same-origin `/blanc/<id>` iframe but install it on the top frame. `maxDepth` bounds a cycle.
 */
export function resolveLivePlayer(start: PlayerFrame, maxDepth = 5): object | null {
  let win: PlayerFrame = start
  for (let depth = 0; depth < maxDepth; depth++) {
    try {
      const candidate = win.livePlayer
      if (isRecord(candidate) && typeof candidate.stopPlayback === 'function') return candidate
    } catch {
      // Cross-origin ancestor: unreadable, and nothing beyond it is reachable.
      break
    }
    const parent = win.parent
    // `window.parent === window` at the top frame — terminator.
    if (!parent || parent === win) break
    win = parent
  }
  return null
}
