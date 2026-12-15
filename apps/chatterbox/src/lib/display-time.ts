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

/** `YYYY-MM-DD-HH-mm-ss` in the display time zone; no `:`, which Windows and macOS Finder reject in filenames. */
export function fileTimestamp(ts = Date.now()): string {
  // CST is a fixed +8 h shift read through the UTC getters.
  const cst = forceCstTime.value
  const d = new Date(cst ? ts + CST_OFFSET_MS : ts)
  const rest = cst
    ? [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
    : [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
  return [cst ? d.getUTCFullYear() : d.getFullYear(), ...rest.map(n => String(n).padStart(2, '0'))].join('-')
}

/** A time's date, clock and zone label in one time zone (the browser's when omitted), as LAPLACE Chat's tooltips show. */
export interface ZonedTime {
  /** Short label such as `PST` or `GMT+8`. */
  zone: string
  /** `2026/11/29周日`. */
  date: string
  /** `08:04:08`. */
  time: string
}

function zonedTime(date: Date, timeZone?: string): ZonedTime {
  const zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
    .formatToParts(date)
    .find(part => part.type === 'timeZoneName')
  return {
    zone: zone?.value ?? '',
    date: date.toLocaleDateString('zh-CN', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    }),
    time: date.toLocaleTimeString('zh-CN', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
  }
}

/** `ts` in the display time zone, then in GMT+8 too when that's a different clock. */
export function zonedTimes(ts: number): ZonedTime[] {
  const date = new Date(ts)
  if (forceCstTime.value) return [zonedTime(date, CST_TIMEZONE)]
  const local = zonedTime(date)
  return date.getTimezoneOffset() === -CST_OFFSET_MS / 60_000 ? [local] : [local, zonedTime(date, CST_TIMEZONE)]
}
