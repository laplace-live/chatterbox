import { describe, expect, test } from 'bun:test'

import { calcAutoCooldownSec, createCpmTracker } from './chat-rate'

describe('createCpmTracker', () => {
  test('returns 0 when empty and floors fresh span to 2 s', () => {
    const tracker = createCpmTracker()
    expect(tracker.getCpm(10_000)).toBe(0)
    tracker.record(10_000)
    // 1 msg in 100 ms extrapolates over the 2 s floor → 30 CPM, not 600.
    expect(tracker.getCpm(10_100)).toBe(30)
  })

  test('prunes entries older than 30 s on both record and getCpm', () => {
    const tracker = createCpmTracker()
    tracker.record(10_000)
    tracker.record(20_000)
    expect(tracker.getCpm(40_000)).toBe(4)
    // 10_000 is now >30 s old at 41_000; only 20_000 remains over 21 s span → round(60000/21000) = 3.
    expect(tracker.getCpm(41_000)).toBe(3)
    tracker.record(75_000)
    expect(tracker.getCpm(75_500)).toBe(30)
    tracker.clear()
    expect(tracker.getCpm(75_500)).toBe(0)
  })
})

describe('calcAutoCooldownSec', () => {
  const bounds = { floorSec: 5, ceilingSec: 60, stealthK: 300 }

  test('uses ceiling when cpm is 0 or negative and clamps to floor/ceiling', () => {
    expect(calcAutoCooldownSec(0, bounds)).toBe(60)
    expect(calcAutoCooldownSec(-5, bounds)).toBe(60)
    expect(calcAutoCooldownSec(3, bounds)).toBe(60)
    expect(calcAutoCooldownSec(10, bounds)).toBe(30)
    expect(calcAutoCooldownSec(20, bounds)).toBe(15)
    expect(calcAutoCooldownSec(30, bounds)).toBe(10)
    expect(calcAutoCooldownSec(60, bounds)).toBe(5)
    expect(calcAutoCooldownSec(200, bounds)).toBe(5)
  })
})
