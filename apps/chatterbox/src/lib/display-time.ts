import { CST_TIMEZONE } from './const'
import { gmSignal } from './gm-signal'

/** CST's fixed UTC offset (ms); exact because Asia/Shanghai has had no DST since 1991. */
const CST_OFFSET_MS = 8 * 60 * 60 * 1000

/** 强制使用中国标准时间: show absolute times in GMT+8 instead of the browser's time zone. */
export const forceCstTime = gmSignal('forceCstTime', false)

/** `toLocaleString('zh-CN', options)` in the display time zone. */
export function formatDateTime(ts: number | string, options?: Omit<Intl.DateTimeFormatOptions, 'timeZone'>): string {
  // Engines only reuse a cached formatter when `options` is undefined, so pass it through unless forced.
  return new Date(ts).toLocaleString('zh-CN', forceCstTime.value ? { ...options, timeZone: CST_TIMEZONE } : options)
}

/** Calendar fields of `ts` in the display time zone; CST is a fixed +8 h shift read through the UTC getters. */
function wallClock(ts: number) {
  if (!forceCstTime.value) {
    const d = new Date(ts)
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
    }
  }
  const d = new Date(ts + CST_OFFSET_MS)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** `HH:mm` today, `MM-DD HH:mm` this year, else `YYYY-MM-DD HH:mm`; "today" is judged in the display time zone. */
export function formatCompactTime(ts: number, now = Date.now()): string {
  const t = wallClock(ts)
  const today = wallClock(now)
  const time = `${pad2(t.hour)}:${pad2(t.minute)}`
  const thisYear = t.year === today.year
  if (thisYear && t.month === today.month && t.day === today.day) return time
  const date = `${pad2(t.month)}-${pad2(t.day)}`
  return thisYear ? `${date} ${time}` : `${t.year}-${date} ${time}`
}

/** `YYYY-MM-DD-HH-mm-ss` in the display time zone; no `:`, which Windows and macOS Finder reject in filenames. */
export function fileTimestamp(ts = Date.now()): string {
  const t = wallClock(ts)
  return [t.year, pad2(t.month), pad2(t.day), pad2(t.hour), pad2(t.minute), pad2(t.second)].join('-')
}
