import { describe, expect, test } from 'bun:test'

import {
  bufferedAhead,
  createBufferLowTracker,
  decidePlaybackRate,
  findHoleSkip,
  IDLE_FAST_RATE,
  IDLE_SLOW_RATE,
  isIdleRate,
  isLiveDuration,
} from './auto-seek-rate'

/**
 * Regression: a finite-duration recording (round-play, `live_status === 2`) pre-buffers ~20s
 * ahead and must NOT be chased (else pinned at 1.3x); genuine live reports non-finite duration
 * (Infinity native, NaN on mpegts.js before metadata) and must be.
 */

// Default buffered-ahead target, seconds.
const T = 1.7

describe('decidePlaybackRate', () => {
  describe('finite-duration recording (round-play / replay) holds 1x', () => {
    test.each([
      { label: '~22s prebuffer (the bug — was 1.3x)', bufferLen: 22, duration: 7219.29 },
      { label: 'comfortable buffer', bufferLen: 1.8, duration: 600 },
      { label: 'draining buffer (no slowdown either)', bufferLen: 0.1, duration: 600 },
    ])('$label', ({ bufferLen, duration }) => {
      expect(decidePlaybackRate(bufferLen, T, duration)).toBe(1)
    })
  })

  // Live duration is Infinity (native player) or NaN (mpegts.js before metadata); same ladder.
  describe.each([
    { kind: 'native player (duration=Infinity)', duration: Number.POSITIVE_INFINITY },
    { kind: 'audio-only mpegts.js (duration=NaN)', duration: Number.NaN },
  ])('genuine live — $kind runs the catch-up ladder', ({ duration }) => {
    test.each([
      { label: 'slowdown: draining 0.15s → 0.1x', bufferLen: 0.15, expected: 0.1 },
      { label: 'slowdown: draining 0.25s → 0.3x', bufferLen: 0.25, expected: 0.3 },
      { label: 'slowdown: draining 0.5s → 0.6x', bufferLen: 0.5, expected: 0.6 },
      { label: 'comfortable: exactly at threshold → idle', bufferLen: T, expected: IDLE_SLOW_RATE },
      { label: 'speedup: 0.5s over threshold → 1.1x', bufferLen: T + 0.5, expected: 1.1 },
      { label: 'speedup: 1.5s over threshold → 1.2x', bufferLen: T + 1.5, expected: 1.2 },
      { label: 'speedup: 2.01s over threshold → 1.3x', bufferLen: T + 2.01, expected: 1.3 },
      { label: 'speedup: 22s buffer → 1.3x', bufferLen: 22, expected: 1.3 },
    ])('$label', ({ bufferLen, expected }) => {
      expect(decidePlaybackRate(bufferLen, T, duration)).toBe(expected)
    })
  })

  describe('misconfigured threshold on live → no decision (null)', () => {
    test.each([
      { label: 'threshold 0', threshold: 0 },
      { label: 'threshold negative', threshold: -1 },
      { label: 'threshold NaN', threshold: Number.NaN },
    ])('$label', ({ threshold }) => {
      expect(decidePlaybackRate(5, threshold, Number.POSITIVE_INFINITY)).toBeNull()
    })
  })

  // Regression: with target ≤ the 0.6s slowdown ceiling the speedup band overlaps slowdown,
  // leaving no rest level so playbackRate flaps 0.6x ↔ 1.1x; an idle dead-band above the ceiling fixes it.
  describe('low latency target keeps a stable idle dead-band (no oscillation)', () => {
    test.each([
      { label: 'just above slowdown ceiling holds idle (was 1.1x → oscillated)', bufferLen: 0.65 },
      { label: '0.7s buffer holds idle', bufferLen: 0.7 },
      { label: '0.8s buffer holds idle', bufferLen: 0.8 },
    ])('target 0.4s: $label', ({ bufferLen }) => {
      expect(decidePlaybackRate(bufferLen, 0.4, Number.POSITIVE_INFINITY)).toBe(IDLE_SLOW_RATE)
    })

    test('still slows a genuinely draining buffer (stall avoidance intact)', () => {
      expect(decidePlaybackRate(0.5, 0.4, Number.POSITIVE_INFINITY)).toBe(0.6)
    })
  })

  // Hidden tab without `autoSeekWhenHidden`: only the idle rates, so nothing audibly chases or sticks mid-chase.
  describe('idleOnly restricts live decisions to the idle rates', () => {
    test.each([
      { label: 'far over target → idle fast (not 1.3x)', bufferLen: 22, expected: IDLE_FAST_RATE },
      { label: 'just over target → idle fast', bufferLen: T + 0.01, expected: IDLE_FAST_RATE },
      { label: 'at target → idle slow', bufferLen: T, expected: IDLE_SLOW_RATE },
      { label: 'draining → idle slow (not 0.1x)', bufferLen: 0.1, expected: IDLE_SLOW_RATE },
    ])('$label', ({ bufferLen, expected }) => {
      expect(decidePlaybackRate(bufferLen, T, Number.POSITIVE_INFINITY, { idleOnly: true })).toBe(expected)
    })

    test('finite-duration recording still holds 1x', () => {
      expect(decidePlaybackRate(22, T, 600, { idleOnly: true })).toBe(1)
    })

    test('misconfigured threshold still declines', () => {
      expect(decidePlaybackRate(5, 0, Number.POSITIVE_INFINITY, { idleOnly: true })).toBeNull()
    })
  })

  describe('speed-ups key off bufferLow, slowdowns off bufferLen', () => {
    test.each([
      {
        label: 'segment burst over a low trough → no speed-up',
        bufferLen: T + 2,
        bufferLow: T - 0.1,
        expected: IDLE_SLOW_RATE,
      },
      { label: 'whole window over target → 1.1x', bufferLen: T + 2, bufferLow: T + 0.5, expected: 1.1 },
      { label: 'whole window far over target → 1.3x', bufferLen: T + 4, bufferLow: T + 2.5, expected: 1.3 },
      { label: 'draining now → slowdown regardless of low', bufferLen: 0.5, bufferLow: 0.5, expected: 0.6 },
    ])('$label', ({ bufferLen, bufferLow, expected }) => {
      expect(decidePlaybackRate(bufferLen, T, Number.POSITIVE_INFINITY, { bufferLow })).toBe(expected)
    })

    test('idleOnly trims only when the low is over target', () => {
      const live = Number.POSITIVE_INFINITY
      expect(decidePlaybackRate(22, T, live, { bufferLow: T - 0.1, idleOnly: true })).toBe(IDLE_SLOW_RATE)
      expect(decidePlaybackRate(22, T, live, { bufferLow: T + 0.1, idleOnly: true })).toBe(IDLE_FAST_RATE)
    })
  })

  // Regression: B站 HLS lands ~2 s of media every ~2 s; judging speed-ups on the instantaneous level trimmed
  // each burst, so every gap drained ~1 s below target into the 0.6x/0.3x/0.1x tiers.
  describe('closed loop over bursty HLS delivery', () => {
    function simulateHls(useLow: boolean): { trough: number; slowSeconds: number } {
      const tracker = createBufferLowTracker()
      let buffered = 4
      let rate = 1
      let trough = Number.POSITIVE_INFINITY
      let slowSeconds = 0
      for (let ms = 0; ms < 180_000; ms += 50) {
        if (ms % 2000 === 0) buffered += 2
        if (ms % 250 === 0) {
          const bufferLow = tracker.push(ms, buffered)
          rate = decidePlaybackRate(buffered, T, Number.POSITIVE_INFINITY, useLow ? { bufferLow } : {}) ?? rate
        }
        buffered = Math.max(0, buffered - rate * 0.05)
        if (ms >= 60_000) {
          trough = Math.min(trough, buffered)
          if (rate < 0.9) slowSeconds += 0.05
        }
      }
      return { trough, slowSeconds }
    }

    test('instantaneous level (the bug) dips into the slowdown tiers', () => {
      const { trough, slowSeconds } = simulateHls(false)
      expect(trough).toBeLessThan(0.6)
      expect(slowSeconds).toBeGreaterThan(0)
    })

    test('recent low holds the trough near target without slowdowns', () => {
      const { trough, slowSeconds } = simulateHls(true)
      expect(trough).toBeGreaterThan(T - 0.4)
      expect(trough).toBeLessThan(T + 0.4)
      expect(slowSeconds).toBe(0)
    })
  })

  // `autoSeekAvoidPops` off: rest at exactly 1x, accepting Chrome's pop on each switch.
  describe('avoidPops off rests at exactly 1x', () => {
    test.each([
      { label: 'at target', bufferLen: T, threshold: T, idleOnly: false },
      { label: 'low-target dead-band', bufferLen: 0.7, threshold: 0.4, idleOnly: false },
      { label: 'hidden, over target', bufferLen: 22, threshold: T, idleOnly: true },
      { label: 'hidden, draining', bufferLen: 0.1, threshold: T, idleOnly: true },
    ])('$label', ({ bufferLen, threshold, idleOnly }) => {
      expect(decidePlaybackRate(bufferLen, threshold, Number.POSITIVE_INFINITY, { idleOnly, avoidPops: false })).toBe(1)
    })

    test('catch-up ladder unchanged', () => {
      expect(decidePlaybackRate(T + 0.5, T, Number.POSITIVE_INFINITY, { avoidPops: false })).toBe(1.1)
      expect(decidePlaybackRate(0.15, T, Number.POSITIVE_INFINITY, { avoidPops: false })).toBe(0.1)
    })
  })

  // Mirrors Chromium's AudioRendererAlgorithm::ChooseBufferMode: rates this close to 1x are copied
  // straight through, and switching between that and the time-stretcher pops.
  function isChromePassthrough(rate: number, sampleRate: number): boolean {
    let olaWindow = Math.round(0.02 * sampleRate)
    olaWindow += olaWindow & 1
    return olaWindow <= Math.ceil(olaWindow / rate) && Math.ceil(olaWindow * rate) >= olaWindow
  }

  describe('with avoidPops, live decisions never land in Chrome’s ~1x passthrough band', () => {
    const sampleRates = [8000, 16000, 22050, 44100, 48000, 96000, 192000]
    const bufferLens = [0, 0.15, 0.25, 0.5, 0.65, 1, T, T + 0.01, T + 0.5, T + 1.5, T + 3, 22]
    test.each([
      { label: 'full ladder', idleOnly: false },
      { label: 'idle only', idleOnly: true },
    ])('$label', ({ idleOnly }) => {
      for (const threshold of [0.4, T, 5]) {
        for (const bufferLen of bufferLens) {
          const rate = decidePlaybackRate(bufferLen, threshold, Number.POSITIVE_INFINITY, { idleOnly })
          if (rate === null) throw new Error('unexpected null decision')
          for (const sampleRate of sampleRates) {
            expect(isChromePassthrough(rate, sampleRate)).toBe(false)
          }
        }
      }
    })

    // Measured in Chrome 159 at 44.1 kHz: resting at 0.999 clicked on every switch like 1x, 0.9985 never did.
    test('sanity: the band matches Chrome', () => {
      for (const sampleRate of sampleRates) expect(isChromePassthrough(1, sampleRate)).toBe(true)
      expect(isChromePassthrough(0.999, 44100)).toBe(true)
      expect(isChromePassthrough(0.9985, 44100)).toBe(false)
    })
  })
})

describe('isLiveDuration', () => {
  test.each([
    { duration: Number.POSITIVE_INFINITY, expected: true },
    { duration: Number.NaN, expected: true },
    { duration: 0, expected: true },
    { duration: 600, expected: false },
  ])('$duration → $expected', ({ duration, expected }) => {
    expect(isLiveDuration(duration)).toBe(expected)
  })
})

describe('bufferedAhead', () => {
  const ranges = [
    [0, 10],
    [11, 15],
  ] as const
  test.each([
    { label: 'counts every range ahead, holes excluded', currentTime: 5, expected: 9 },
    { label: 'inside a hole', currentTime: 10.5, expected: 4 },
    { label: 'ignores ranges behind', currentTime: 12, expected: 3 },
    { label: 'past everything', currentTime: 20, expected: 0 },
  ])('$label', ({ currentTime, expected }) => {
    expect(bufferedAhead(ranges, currentTime)).toBe(expected)
  })
})

// Ranges recorded in room 52030 over a slow link: B站 skipped segments, and Chrome froze at each hole until B站 seeked.
describe('findHoleSkip', () => {
  test.each([
    {
      label: 'stalled 0.18 s short of a range end → just inside the next range',
      ranges: [
        [120.987, 136.491],
        [137.671, 137.899],
      ],
      currentTime: 136.313,
      expected: 137.721,
    },
    {
      label: "stuck inside a hole (B站's own seek landed there) → next range",
      ranges: [
        [166.866, 180.352],
        [183.55, 185.536],
      ],
      currentTime: 182.868,
      expected: 183.6,
    },
    {
      label: 'next range shorter than the landing offset → its end',
      ranges: [
        [0, 10.05],
        [11, 11.02],
      ],
      currentTime: 10,
      expected: 11.02,
    },
    {
      label: 'plain underrun, nothing after → null',
      ranges: [[0, 10.05]],
      currentTime: 10,
      expected: null,
    },
    {
      label: 'data ahead in the current range → null',
      ranges: [
        [0, 12],
        [13, 15],
      ],
      currentTime: 10,
      expected: null,
    },
    {
      label: '~20 s hole after a download stall → next range',
      ranges: [
        [158.485, 167.829],
        [187.721, 188.181],
      ],
      currentTime: 167.691,
      expected: 187.771,
    },
    {
      label: 'hole wider than 60 s → null',
      ranges: [
        [0, 10.05],
        [75, 80],
      ],
      currentTime: 10,
      expected: null,
    },
  ] satisfies Array<{
    label: string
    ranges: Array<[number, number]>
    currentTime: number
    expected: number | null
  }>)('$label', ({ ranges, currentTime, expected }) => {
    const skipTo = findHoleSkip(ranges, currentTime)
    if (expected === null) expect(skipTo).toBeNull()
    else expect(skipTo).toBeCloseTo(expected, 6)
  })
})

describe('createBufferLowTracker', () => {
  test('returns the lowest reading inside the window, forgetting older ones', () => {
    const tracker = createBufferLowTracker(5000)
    expect(tracker.push(0, 2)).toBe(2)
    expect(tracker.push(1000, 1)).toBe(1)
    expect(tracker.push(2000, 3)).toBe(1)
    expect(tracker.push(6100, 3)).toBe(3)
  })

  test('reset drops history', () => {
    const tracker = createBufferLowTracker(5000)
    tracker.push(0, 0.2)
    tracker.reset()
    expect(tracker.push(100, 2)).toBe(2)
  })
})

describe('isIdleRate', () => {
  test.each([
    { rate: 1, expected: true },
    { rate: IDLE_SLOW_RATE, expected: true },
    { rate: IDLE_FAST_RATE, expected: true },
    { rate: 1.1, expected: false },
    { rate: 0.6, expected: false },
  ])('$rate → $expected', ({ rate, expected }) => {
    expect(isIdleRate(rate)).toBe(expected)
  })
})
