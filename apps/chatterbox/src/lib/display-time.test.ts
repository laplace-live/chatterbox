import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { loadWithFakeGm } from '../testing/fake-gm'

const load = (forceCst?: boolean) =>
  loadWithFakeGm<typeof import('./display-time')>(
    new URL('./display-time.ts', import.meta.url),
    forceCst === undefined ? [] : [['forceCstTime', forceCst]]
  )

// 2026-11-29 00:05:09 in GMT+8 is still 2026-11-28 08:05:09 in Los Angeles (PST).
const TS = Date.UTC(2026, 10, 28, 16, 5, 9)

let savedTz: string | undefined
beforeAll(() => {
  savedTz = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
})
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ
  else process.env.TZ = savedTz
})

describe('forceCstTime', () => {
  test('defaults to off and persists the default', async () => {
    const mod = await load()
    expect(mod.forceCstTime.value).toBe(false)
    expect(mod.store.get('forceCstTime')).toBe(false)
  })
})

describe('formatDateTime', () => {
  test('uses the browser time zone by default', async () => {
    const mod = await load()
    expect(mod.formatDateTime(TS)).toBe('2026/11/28 08:05:09')
  })

  test('uses GMT+8 when forced and follows the setting live', async () => {
    const mod = await load(true)
    expect(mod.formatDateTime(TS)).toBe('2026/11/29 00:05:09')
    expect(mod.formatDateTime(new Date(TS).toISOString())).toBe('2026/11/29 00:05:09')
    expect(mod.formatDateTime(TS, { timeStyle: 'medium' })).toBe('00:05:09')
    mod.forceCstTime.value = false
    expect(mod.formatDateTime(TS, { timeStyle: 'medium' })).toBe('08:05:09')
  })
})

describe('zonedTimes', () => {
  test('adds GMT+8 below the browser time zone', async () => {
    expect((await load()).zonedTimes(TS)).toEqual([
      { zone: 'PST', date: '2026/11/28周六', time: '08:05:09' },
      { zone: 'GMT+8', date: '2026/11/29周日', time: '00:05:09' },
    ])
  })

  test('shows only GMT+8 when forced', async () => {
    expect((await load(true)).zonedTimes(TS)).toEqual([{ zone: 'GMT+8', date: '2026/11/29周日', time: '00:05:09' }])
  })
})

describe('fileTimestamp', () => {
  test('is colon-free and follows the display time zone', async () => {
    expect((await load(true)).fileTimestamp(TS)).toBe('2026-11-29-00-05-09')
    expect((await load(false)).fileTimestamp(TS)).toBe('2026-11-28-08-05-09')
  })
})
