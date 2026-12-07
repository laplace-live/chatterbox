import { describe, expect, test } from 'bun:test'

import {
  createSupplyLagTracker,
  orderStreamCandidates,
  SUPPLY_LAG_LIMIT_S,
  SUPPLY_LAG_WINDOW_MS,
  streamEdgeKey,
  streamName,
} from './audio-only-supply'

// Room 26832833, two `getRoomPlayInfo` replies a minute apart: the `/live-bvc/<n>/` segment differs per reply.
const AVC_A =
  'https://d1--ov-gotcha07.bilivideo.com/live-bvc/755162/live_ye7f9jj572_SJpnCAu_1b17rk_2500.flv?expires=1&ptype=1'
const AVC_A_LATER =
  'https://d1--ov-gotcha07.bilivideo.com/live-bvc/168786/live_ye7f9jj572_SJpnCAu_1b17rk_2500.flv?expires=2&ptype=1'
const AVC_B = 'https://d1--ov-gotcha07b.bilivideo.com/live-bvc/755162/live_ye7f9jj572_SJpnCAu_1b17rk_2500.flv?ptype=1'
const HEVC_A =
  'https://d1--ov-gotcha07.bilivideo.com/live-bvc/943480/live_ye7f9jj572_SJpnCAu_1b17rk_minihevc.flv?ptype=1'
const HEVC_B =
  'https://d1--ov-gotcha07b.bilivideo.com/live-bvc/943480/live_ye7f9jj572_SJpnCAu_1b17rk_minihevc.flv?ptype=1'

describe('createSupplyLagTracker', () => {
  /** Feed the newest media time `supply(s)` at wall second `s` every 2 s; the first second the limit trips, or `null`. */
  function firstTrip(supply: (s: number) => number, seconds: number): number | null {
    const tracker = createSupplyLagTracker()
    for (let s = 0; s <= seconds; s += 2) {
      if (tracker.push(s * 1000, supply(s)) >= SUPPLY_LAG_LIMIT_S) return s
    }
    return null
  }

  // Measured: the avc FLV edge fed 0.80–0.96x for minutes while its hevc FLV kept up.
  test('an edge feeding 0.82x trips within 20 s', () => {
    const trip = firstTrip(s => 9 + 0.82 * s, 600)
    expect(trip).not.toBeNull()
    expect(trip).toBeLessThanOrEqual(20)
  })

  test('a connection that hangs at 30 s trips 4 s later', () => {
    expect(firstTrip(s => 9 + Math.min(s, 30), 60)).toBe(34)
  })

  test('0.985x trips within the window', () => {
    expect(firstTrip(s => 9 + 0.985 * s, 1800)).toBeLessThanOrEqual(SUPPLY_LAG_WINDOW_MS / 1000)
  })

  test('0.992x, which the 0.99x idle rate absorbs, never trips', () => {
    expect(firstTrip(s => 9 + 0.992 * s, 1800)).toBeNull()
  })

  // Healthy FLV on a slow link: gaps up to ~1 s that TCP then catches up, plus a rarer 2.5 s stall.
  test('real-time supply with caught-up stalls never trips', () => {
    const stalled = (s: number): number => (s % 60 === 30 ? 2.5 : s % 10 === 2 ? 1.1 : 0)
    expect(firstTrip(s => 9 + s - stalled(s), 1800)).toBeNull()
  })

  test('the startup burst sets the baseline instead of reading as lag', () => {
    expect(firstTrip(s => (s === 0 ? 1.5 : 9 + s), 600)).toBeNull()
  })

  test('lows older than the window are forgotten', () => {
    const tracker = createSupplyLagTracker()
    tracker.push(0, 20)
    expect(tracker.push(150_000, 165)).toBeCloseTo(5, 6)
    expect(tracker.push(301_000, 316)).toBeCloseTo(0, 6)
  })

  test('reset drops history', () => {
    const tracker = createSupplyLagTracker()
    tracker.push(0, 20)
    tracker.reset()
    expect(tracker.push(60_000, 1)).toBe(0)
  })
})

describe('stream keys', () => {
  test('streamName is the transcode, shared by every host and API reply', () => {
    expect(streamName(AVC_A)).toBe('live_ye7f9jj572_SJpnCAu_1b17rk_2500.flv')
    expect(streamName(AVC_B)).toBe(streamName(AVC_A_LATER))
    expect(streamName(HEVC_A)).not.toBe(streamName(AVC_A))
  })

  test('streamEdgeKey survives a new /live-bvc/<n>/ path but tells hosts apart', () => {
    expect(streamEdgeKey(AVC_A)).toBe(streamEdgeKey(AVC_A_LATER))
    expect(streamEdgeKey(AVC_A)).not.toBe(streamEdgeKey(AVC_B))
    expect(streamEdgeKey(AVC_A)).toBe('d1--ov-gotcha07.bilivideo.com/live_ye7f9jj572_SJpnCAu_1b17rk_2500.flv')
  })

  test('IP hosts keep their port', () => {
    expect(streamEdgeKey('https://114.230.222.34:4463/live-bvc/1/live_1_2.flv?ptype=1')).toBe(
      '114.230.222.34:4463/live_1_2.flv'
    )
  })
})

describe('orderStreamCandidates', () => {
  const urls = [AVC_A, AVC_B, HEVC_A, HEVC_B]

  test('keeps the API order with nothing to avoid', () => {
    expect(orderStreamCandidates(urls, null, new Set())).toEqual(urls)
  })

  test('a lagging transcode goes last on every host', () => {
    expect(orderStreamCandidates(urls, null, new Set([streamName(AVC_A)]))).toEqual([HEVC_A, HEVC_B, AVC_A, AVC_B])
  })

  test('a failed edge goes last, matched across API replies', () => {
    expect(orderStreamCandidates(urls, streamEdgeKey(AVC_A_LATER), new Set())).toEqual([AVC_B, HEVC_A, HEVC_B, AVC_A])
  })

  test('a failed edge of a healthy transcode still beats a lagging transcode', () => {
    expect(orderStreamCandidates(urls, streamEdgeKey(HEVC_A), new Set([streamName(AVC_A)]))).toEqual([
      HEVC_B,
      HEVC_A,
      AVC_A,
      AVC_B,
    ])
  })
})
