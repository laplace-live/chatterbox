import { describe, expect, test } from 'bun:test'

import { decidePlaybackRate, IDLE_FAST_RATE, IDLE_SLOW_RATE, isIdleRate } from './auto-seek-rate'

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
