import type { BilibiliInternal } from '@laplace.live/internal'

import type { BilibiliGetEmoticonsResponse } from '../types'

import { BASE_URL } from './const'
import { applyGetInfoByUserDanmakuLength } from './danmaku-limit'
import { isEmoticonUnique } from './emoticon'
import { applyGetInfoByUserMedal } from './fans-medal-room'
import { availableDanmakuColors, cachedEmoticonPackages, cachedRoomId, cachedStreamerUid } from './store'
import { errorMessage, extractRoomNumber, readPath } from './utils'
import { cachedWbiKeys, encodeWbi } from './wbi'

/** Default Bilibili danmaku color palette (used when room config not loaded). */
const DEFAULT_DANMAKU_COLORS = [
  '0xe33fff',
  '0x54eed8',
  '0x58c1de',
  '0x455ff6',
  '0x975ef9',
  '0xc35986',
  '0xff8c21',
  '0x00fffc',
  '0x7eff00',
  '0xffed4f',
  '0xff9800',
]

/** Reads a single cookie value by name from `document.cookie`. */
function getCookie(name: string): string | undefined {
  const prefix = `${name}=`
  return document.cookie
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith(prefix))
    ?.slice(prefix.length)
}

/** Gets the spm_prefix value from the meta tag for web_location. */
export function getSpmPrefix(): string {
  return document.querySelector('meta[name="spm_prefix"]')?.getAttribute('content') ?? '444.8'
}

/** Gets the CSRF token from browser cookies (bili_jct). */
export function getCsrfToken(): string | undefined {
  return getCookie('bili_jct')
}

/** Gets the logged-in user's UID from browser cookies (DedeUserID). */
export function getDedeUid(): string | undefined {
  return getCookie('DedeUserID')
}

/** Logged-in user's display name from the nav API; null when unavailable or slower than 5 s. */
export async function fetchSelfUname(): Promise<string | null> {
  try {
    const resp = await fetch(BASE_URL.BILIBILI_NAV, { credentials: 'include', signal: AbortSignal.timeout(5000) })
    const uname = readPath(await resp.json(), 'data', 'uname')
    return typeof uname === 'string' && uname ? uname : null
  } catch {
    return null
  }
}

/** JSON body of a GET sent with cookies; throws on a non-2xx status. The body's shape is trusted, not checked. */
async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, { method: 'GET', credentials: 'include', ...init })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${resp.statusText}`)
  return resp.json()
}

/** A user's name, avatar, gender, sign, verification and follow counts. */
export type UserCard = BilibiliInternal.HTTPS.Prod.Card['data']

const userCards = new Map<number, Promise<UserCard>>()

async function loadUserCard(uid: number): Promise<UserCard> {
  const json = await getJson<BilibiliInternal.HTTPS.Prod.Card>(`${BASE_URL.BILIBILI_USER_CARD}?mid=${uid}`, {
    signal: AbortSignal.timeout(5000),
  })
  if (json.code !== 0) throw new Error(json.message || `code ${json.code}`)
  return json.data
}

/** The profile card of a real uid (> 0), cached for the page's lifetime unless loading it failed. */
export function fetchUserCard(uid: number): Promise<UserCard> {
  const cached = userCards.get(uid)
  if (cached) return cached
  const card = loadUserCard(uid)
  userCards.set(uid, card)
  card.catch(() => userCards.delete(uid))
  return card
}

/** Returns the cached room ID, else fetches (and caches) the real one for the URL's room number. */
export async function ensureRoomId(): Promise<number> {
  const cached = cachedRoomId.value
  if (cached !== null) return cached
  const room = await getJson<{ data: { room_id: number; uid: number } }>(
    `${BASE_URL.BILIBILI_ROOM_INIT}?id=${extractRoomNumber(window.location.href)}`
  )
  cachedStreamerUid.value = room.data.uid
  cachedRoomId.value = room.data.room_id
  return room.data.room_id
}

export async function fetchEmoticons(roomId: number): Promise<void> {
  const json = await getJson<BilibiliGetEmoticonsResponse>(
    `${BASE_URL.BILIBILI_GET_EMOTICONS}?platform=pc&room_id=${roomId}`
  )
  if (json?.code === 0 && json.data?.data) {
    // 把傻逼b豆表情移除（pkg_id === 100）
    cachedEmoticonPackages.value = json.data.data.filter(pkg => pkg.pkg_id !== 100)
  }
}

/** Fallback `getInfoByUser` fetch (danmaku cap, fans medal) when `fetch-hijack` missed the page's initial request (e.g. `vite dev`). */
export async function fetchDanmakuMaxLength(roomId: number): Promise<void> {
  const json = await getJson<unknown>(`${BASE_URL.BILIBILI_GET_INFO_BY_USER}?room_id=${roomId}`, {
    signal: AbortSignal.timeout(5000),
  })
  applyGetInfoByUserDanmakuLength(json, { roomId })
  applyGetInfoByUserMedal(json, { roomId })
}

export interface SendDanmakuResult {
  success: boolean
  message: string
  isEmoticon: boolean
  error?: string
  /** Set when preempted or cancelled before posting; treat as benign skip, not failure. */
  cancelled?: boolean
  /** Bilibili answered with a rejection, so the message was not posted; unset when the outcome is unknown (network error). */
  rejected?: boolean
}

/** Sends a single danmaku message to the Bilibili live room. */
export async function sendDanmaku(message: string, roomId: number, csrfToken: string): Promise<SendDanmakuResult> {
  const isEmoticon = isEmoticonUnique(message)

  const form = new FormData()
  form.append('bubble', '2')
  form.append('msg', message)
  form.append('color', '16777215')
  form.append('mode', '1')
  form.append('room_type', '0')
  form.append('jumpfrom', '0')
  form.append('reply_mid', '0')
  form.append('reply_attr', '0')
  form.append('replay_dmid', '')
  form.append('statistics', '{"appId":100,"platform":5}')
  form.append('fontsize', '25')
  form.append('rnd', String(Math.floor(Date.now() / 1000)))
  form.append('roomid', String(roomId))
  form.append('csrf', csrfToken)
  form.append('csrf_token', csrfToken)

  if (isEmoticon) {
    form.append('dm_type', '1')
    // Bilibili's API requires this empty object.
    form.append('emoticon_options', '{}')
  }

  try {
    const query = cachedWbiKeys ? encodeWbi({ web_location: getSpmPrefix() }, cachedWbiKeys) : ''
    const resp = await fetch(`${BASE_URL.BILIBILI_MSG_SEND}?${query}`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    })
    const json: { code?: number; message?: string; msg?: string } = await resp.json()
    if ((json.code !== undefined && json.code !== 0) || json.message) {
      const error = json.message || json.msg || `code ${json.code}`
      return { success: false, message, isEmoticon, error, rejected: true }
    }
    return { success: true, message, isEmoticon }
  } catch (err) {
    return { success: false, message, isEmoticon, error: errorMessage(err) }
  }
}

/** Saves one of this room's danmaku settings (`mode` or `color`); errors swallowed as best-effort. */
async function setDanmakuConfig(roomId: number, csrfToken: string, name: string, value: string): Promise<void> {
  const form = new FormData()
  form.append('room_id', String(roomId))
  form.append(name, value)
  form.append('csrf_token', csrfToken)
  form.append('csrf', csrfToken)
  form.append('visit_id', '')
  try {
    await fetch(BASE_URL.BILIBILI_MSG_CONFIG, { method: 'POST', credentials: 'include', body: form })
  } catch {
    // non-critical
  }
}

/** Sets the danmaku display mode (e.g. '1' = scroll); errors swallowed as best-effort. */
export async function setDanmakuMode(roomId: number, csrfToken: string, mode: string): Promise<void> {
  await setDanmakuConfig(roomId, csrfToken, 'mode', mode)
}

/** Applies a random danmaku color from the room palette (or default); errors swallowed as best-effort. */
export async function setRandomDanmakuColor(roomId: number, csrfToken: string): Promise<void> {
  const colorSet = availableDanmakuColors.value ?? DEFAULT_DANMAKU_COLORS
  const color = colorSet[Math.floor(Math.random() * colorSet.length)] ?? '0xffffff'
  await setDanmakuConfig(roomId, csrfToken, 'color', color)
}
