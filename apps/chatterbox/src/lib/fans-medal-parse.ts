import type { FansMedal } from '../types'

import { isRecord, readPath } from './utils'

function toInt(raw: unknown, fallback = 0): number {
  const n = Number(raw)
  return Number.isFinite(n) ? Math.floor(n) : fallback
}

function toFlag(raw: unknown): boolean {
  return raw === 1 || raw === true || raw === '1'
}

// B站's own fallbacks for a medal without `v2_medal_color_*`.
const DEFAULT_MEDAL_FILL = 'rgba(151, 158, 189, 0.8)'
const DEFAULT_MEDAL_TEXT = '#FFFFFF'

function readText(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' && raw ? raw : fallback
}

/** First candidate that is a non-blank string, trimmed; empty when none is. */
function firstTrimmed(...candidates: unknown[]): string {
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
  }
  return ''
}

/**
 * B站's v2 look, read like its own renderer: colors (`#RRGGBBAA`, grey when unlit) and a lit guard medal's icon.
 * A payload without a lit flag counts as lit.
 */
function readMedalLook(display: Record<string, unknown>, rawLighted: unknown, guardLevel: number) {
  const isLighted = rawLighted === undefined || toFlag(rawLighted)
  return {
    colorStart: readText(display.v2_medal_color_start, DEFAULT_MEDAL_FILL),
    colorEnd: readText(display.v2_medal_color_end, DEFAULT_MEDAL_FILL),
    colorBorder: readText(display.v2_medal_color_border, DEFAULT_MEDAL_FILL),
    colorText: readText(display.v2_medal_color_text, DEFAULT_MEDAL_TEXT),
    guardIcon: isLighted && guardLevel > 0 ? readText(display.guard_icon) : '',
    isLighted,
    guardLevel,
  }
}

/** Normalize a `fansMedal/panel` item (`{ medal, anchor_info, room_info, uinfo_medal }`) or legacy flat payload. */
export function normalizeFansMedal(raw: unknown): FansMedal | null {
  if (!isRecord(raw)) return null
  const medal = isRecord(raw.medal) ? raw.medal : raw
  // B站's own medal list draws `uinfo_medal`; the panel's `medal` carries no usable v2 colors.
  const display = isRecord(raw.uinfo_medal) ? raw.uinfo_medal : medal
  const anchor = isRecord(raw.anchor_info) ? raw.anchor_info : raw
  const room = isRecord(raw.room_info) ? raw.room_info : isRecord(raw.roominfo) ? raw.roominfo : raw

  const medalId = toInt(medal.medal_id ?? medal.id)
  const medalName = firstTrimmed(medal.medal_name)
  if (medalId <= 0 || !medalName) return null

  return {
    medalId,
    medalName,
    level: Math.max(0, toInt(medal.level)),
    targetId: toInt(medal.target_id ?? anchor.uid),
    targetName: firstTrimmed(anchor.nick_name, raw.target_name, raw.uname),
    roomId: toInt(room.room_id ?? raw.roomid),
    ...readMedalLook(
      display,
      medal.is_lighted ?? medal.is_light ?? raw.is_lighted,
      toInt(medal.guard_level ?? raw.guard_level)
    ),
    todayFeed: toInt(medal.today_feed ?? raw.today_feed ?? raw.intimacy),
    dayLimit: toInt(medal.day_limit ?? raw.day_limit),
  }
}

function normalizeV2OrRoomMedal(raw: unknown): FansMedal | null {
  if (!isRecord(raw) || Array.isArray(raw)) return null
  const medalName = firstTrimmed(raw.name, raw.medal_name)
  if (!medalName) return null

  const medalId = toInt(raw.id ?? raw.medal_id)
  const targetId = toInt(raw.ruid ?? raw.target_id)
  const level = Math.max(0, toInt(raw.level))
  if (medalId <= 0 && targetId <= 0 && level <= 0) return null

  return {
    medalId,
    medalName,
    level,
    targetId,
    targetName: firstTrimmed(raw.target_name, raw.uname),
    roomId: toInt(raw.target_roomid ?? raw.roomid ?? raw.room_id),
    ...readMedalLook(raw, raw.is_light ?? raw.is_lighted, toInt(raw.guard_level)),
    todayFeed: toInt(raw.today_feed),
    dayLimit: toInt(raw.day_limit),
  }
}

/** True when two medal records represent the same fans medal (falls back to `targetId` when `curr_weared_v2` omits `id`). */
export function isSameFansMedal(a: FansMedal | null, b: FansMedal | null): boolean {
  if (!a || !b) return false
  if (a.medalId > 0 && b.medalId > 0) return a.medalId === b.medalId
  if (a.targetId > 0 && b.targetId > 0) return a.targetId === b.targetId
  return a.medalName === b.medalName
}

export interface ParsedRoomMedalInfo {
  displayed: FansMedal | null
  /** Undefined when absent from payload; `null` when explicitly unworn. */
  weared?: FansMedal | null
}

/** Parse `getInfoByUser` `data.medal` into room-displayed (`curr_show`) and globally worn (`curr_weared_v2`) medals. */
export function parseGetInfoByUserMedal(payload: unknown): ParsedRoomMedalInfo | null {
  if (!isRecord(payload) || payload.code !== 0 || !isRecord(payload.data) || !isRecord(payload.data.medal)) return null

  const medalObj = payload.data.medal
  const unworn = medalObj.is_weared === false || medalObj.is_weared === 0
  const currWeared = normalizeV2OrRoomMedal(medalObj.curr_weared)

  let displayed: FansMedal | null
  if ('curr_show' in medalObj) {
    const show = normalizeV2OrRoomMedal(medalObj.curr_show)
    displayed =
      show && currWeared && isSameFansMedal(show, currWeared)
        ? {
            ...show,
            targetName: show.targetName || currWeared.targetName,
            roomId: show.roomId || currWeared.roomId,
            todayFeed: show.todayFeed || currWeared.todayFeed,
            dayLimit: show.dayLimit || currWeared.dayLimit,
          }
        : show
  } else {
    displayed = unworn ? null : currWeared
  }

  const weared =
    'curr_weared_v2' in medalObj ? (unworn ? null : normalizeV2OrRoomMedal(medalObj.curr_weared_v2)) : undefined
  return { displayed, weared }
}

/** Merge medal arrays by `medalId`, keeping first-seen order and replacing duplicates with newer entries. */
export function mergeFansMedals(existing: readonly FansMedal[], incoming: readonly FansMedal[]): FansMedal[] {
  const byId = new Map<number, FansMedal>()
  for (const item of existing) byId.set(item.medalId, item)
  for (const item of incoming) byId.set(item.medalId, item)
  return [...byId.values()]
}

/** Bilibili's `message` (or `msg`) error text; empty when absent. */
export function readBilibiliMessage(payload: unknown): string {
  return readText(readPath(payload, 'message')) || readText(readPath(payload, 'msg'))
}

function isWornPanelEntry(raw: unknown): boolean {
  if (!isRecord(raw)) return false
  const medal = isRecord(raw.medal) ? raw.medal : raw
  return toFlag(medal.wearing_status ?? raw.wearing_status ?? medal.is_used ?? raw.is_used)
}

export interface ParsedFansMedalPanel {
  medals: FansMedal[]
  total: number
  hasMore: boolean
  weared: FansMedal | null
}

/** Parse `fansMedal/panel` JSON into a deduplicated medal list and pagination metadata. */
export function parseFansMedalPanelResponse(payload: unknown): ParsedFansMedalPanel {
  if (!isRecord(payload) || payload.code !== 0 || !isRecord(payload.data)) {
    throw new Error(readBilibiliMessage(payload) || '获取粉丝牌失败')
  }
  const data = payload.data
  const rawSpecial = Array.isArray(data.special_list) ? data.special_list : []
  const rawList = Array.isArray(data.list) ? data.list : []
  // Later duplicates win, matching `mergeFansMedals`.
  const medalsById = new Map<number, FansMedal>()
  const wornById = new Map<number, boolean>()
  for (const entry of [...rawSpecial, ...rawList]) {
    const medal = normalizeFansMedal(entry)
    if (!medal) continue
    medalsById.set(medal.medalId, medal)
    wornById.set(medal.medalId, isWornPanelEntry(entry))
  }
  const medals = [...medalsById.values()]
  const weared = medals.find(m => wornById.get(m.medalId)) ?? null
  const pageInfo = isRecord(data.page_info) ? data.page_info : null
  const currentPage = toInt(pageInfo?.current_page, 1)
  const totalPage = toInt(pageInfo?.total_page, 1)
  const total = toInt(data.total_number ?? data.count ?? pageInfo?.total, medals.length)
  const hasMore = Boolean(pageInfo?.has_more) || currentPage < totalPage
  return { medals, total, hasMore, weared }
}
