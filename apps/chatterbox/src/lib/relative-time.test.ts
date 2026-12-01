import { describe, expect, test } from 'bun:test'

import { elapsedSince, formatRelativeTime, timeFromNow } from './relative-time'

const NOW = 1_795_880_000_000
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const ago = (ms: number) => formatRelativeTime(elapsedSince(NOW - ms, NOW))

describe('formatRelativeTime', () => {
  test('counts seconds under a minute, and a future time as now', () => {
    expect(ago(0)).toBe('0 秒前')
    expect(ago(12 * SECOND)).toBe('12 秒前')
    expect(ago(-5 * SECOND)).toBe('0 秒前')
  })

  test('shows the largest unit and the next two, skipping zeros', () => {
    expect(ago(3 * MINUTE + 20 * SECOND)).toBe('3 分钟 20 秒前')
    expect(ago(3 * MINUTE)).toBe('3 分钟前')
    expect(ago(2 * HOUR + 5 * MINUTE + 3 * SECOND)).toBe('2 小时 5 分钟 3 秒前')
    expect(ago(DAY + 3 * HOUR + 25 * MINUTE + 10 * SECOND)).toBe('1 天 3 小时 25 分钟前')
  })

  test('months are 30 days and years 365', () => {
    expect(ago(45 * DAY + 5 * HOUR)).toBe('1 个月 15 天 5 小时前')
    expect(ago(365 * DAY)).toBe('1 年前')
    expect(ago(400 * DAY + 5 * HOUR)).toBe('1 年 1 个月 5 天前')
  })
})

describe('timeFromNow', () => {
  const from = (ms: number) => timeFromNow(NOW - ms, NOW)

  test('follows dayjs fromNow’s steps in zh-cn', () => {
    expect(from(0)).toBe('几秒前')
    expect(from(44 * SECOND)).toBe('几秒前')
    expect(from(45 * SECOND)).toBe('1 分钟前')
    expect(from(90 * SECOND)).toBe('2 分钟前')
    expect(from(44 * MINUTE)).toBe('44 分钟前')
    expect(from(45 * MINUTE)).toBe('1 小时前')
    expect(from(90 * MINUTE)).toBe('2 小时前')
    expect(from(21 * HOUR)).toBe('21 小时前')
    expect(from(22 * HOUR)).toBe('1 天前')
    expect(from(DAY + 18 * HOUR)).toBe('2 天前')
    expect(from(25 * DAY)).toBe('25 天前')
    expect(from(26 * DAY)).toBe('1 个月前')
    expect(from(46 * DAY)).toBe('2 个月前')
    expect(from(320 * DAY)).toBe('1 年前')
    expect(from(600 * DAY)).toBe('2 年前')
  })

  test('a future time counts as now', () => {
    expect(from(-5 * MINUTE)).toBe('几秒前')
  })
})
