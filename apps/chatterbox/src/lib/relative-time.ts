// Ports of LAPLACE Chat's relative times, Chinese only: `timeFromNow` (dayjs `fromNow`) and `utils/relative-time.ts`.

/** Time between two moments; months count 30 days and years 365, so neither is calendar-exact. */
export interface Elapsed {
  years: number
  months: number
  days: number
  hours: number
  minutes: number
  seconds: number
}

/** How long before `now` the epoch-ms `timestamp` was; a future one counts as now. */
export function elapsedSince(timestamp: number, now: number): Elapsed {
  const seconds = Math.floor(Math.max(0, now - timestamp) / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const years = Math.floor(days / 365)
  // Months count what whole years leave, so a year to the day reads as `1 年`, not `1 年 5 天`.
  const daysInYear = days - years * 365
  const months = Math.floor(daysInYear / 30)
  return {
    years,
    months,
    days: daysInYear - months * 30,
    hours: hours - days * 24,
    minutes: minutes - hours * 60,
    seconds: seconds - minutes * 60,
  }
}

const UNITS = [
  ['years', '年'],
  ['months', '个月'],
  ['days', '天'],
  ['hours', '小时'],
  ['minutes', '分钟'],
  ['seconds', '秒'],
] as const

/**
 * The largest non-zero unit and up to two after it, skipping zeros.
 * @example formatRelativeTime(elapsedSince(at, Date.now())) // '2 小时 5 分钟前'
 */
export function formatRelativeTime(elapsed: Elapsed): string {
  const first = UNITS.findIndex(([unit]) => elapsed[unit] > 0)
  if (first === -1) return '0 秒前'
  const parts = UNITS.slice(first, first + 3)
    .filter(([unit]) => elapsed[unit] > 0)
    .map(([unit, label]) => `${elapsed[unit]} ${label}`)
  return `${parts.join(' ')}前`
}

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

function addMonths(date: Date, months: number): number {
  const next = new Date(date)
  next.setDate(1)
  next.setMonth(next.getMonth() + months)
  const daysInMonth = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
  next.setDate(Math.min(date.getDate(), daysInMonth))
  return next.getTime()
}

// moment's calendar month difference, which dayjs uses: whole months plus the share of the one in progress.
function monthDiff(a: Date, b: Date): number {
  if (a.getDate() < b.getDate()) return -monthDiff(b, a)
  const whole = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth())
  const anchor = addMonths(a, whole)
  const behind = b.getTime() - anchor < 0
  const anchor2 = addMonths(a, whole + (behind ? -1 : 1))
  return -(whole + (b.getTime() - anchor) / (behind ? anchor - anchor2 : anchor2 - anchor)) || 0
}

type Unit = 'seconds' | 'minutes' | 'hours' | 'days' | 'months' | 'years'

// dayjs `relativeTime`'s steps and zh-cn wording: a step holds up to `max`, counted in the last `unit` given.
const STEPS: { unit?: Unit; max: number; text: (n: number) => string }[] = [
  { unit: 'seconds', max: 44, text: () => '几秒' },
  { max: 89, text: () => '1 分钟' },
  { unit: 'minutes', max: 44, text: n => `${n} 分钟` },
  { max: 89, text: () => '1 小时' },
  { unit: 'hours', max: 21, text: n => `${n} 小时` },
  { max: 35, text: () => '1 天' },
  { unit: 'days', max: 25, text: n => `${n} 天` },
  { max: 45, text: () => '1 个月' },
  { unit: 'months', max: 10, text: n => `${n} 个月` },
  { max: 17, text: () => '1 年' },
  { unit: 'years', max: Number.POSITIVE_INFINITY, text: n => `${n} 年` },
]

/**
 * How LAPLACE Chat words a time in a list: one rounded unit, like `几秒前`, `3 分钟前` or `2 天前`.
 * @param timestamp - Epoch ms; a future one counts as now.
 */
export function timeFromNow(timestamp: number, now: number): string {
  const at = new Date(now)
  const then = new Date(Math.min(timestamp, now))
  const diff = at.getTime() - then.getTime()
  const months = monthDiff(at, then)
  const amounts: Record<Unit, number> = {
    seconds: diff / SECOND_MS,
    minutes: diff / MINUTE_MS,
    hours: diff / HOUR_MS,
    // Days follow the wall clock across a DST change, as dayjs counts them.
    days: (diff - (at.getTimezoneOffset() - then.getTimezoneOffset()) * MINUTE_MS) / DAY_MS,
    months,
    years: months / 12,
  }
  let count = 0
  for (const [i, step] of STEPS.entries()) {
    if (step.unit) count = Math.round(Math.abs(amounts[step.unit]))
    if (count <= step.max) {
      // As dayjs: a count that rounds to 1 takes the singular wording of the step before.
      return `${(count <= 1 && i > 0 ? STEPS[i - 1] : step).text(count)}前`
    }
  }
  return ''
}
