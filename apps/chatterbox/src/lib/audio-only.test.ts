import { describe, expect, mock, test } from 'bun:test'
import { signal } from '@preact/signals'

import type { RoomPlayInfoResponse } from './audio-only'
import type { AudioOnlyMode } from './store'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as audioOnlySupply from './audio-only-supply'
import * as audioOnlyVolume from './audio-only-volume'
import * as constants from './const'
import * as playerDom from './player-dom'
import * as utils from './utils'

const PRIMARY_HOST = 'd1--ov-gotcha07.bilivideo.com'
const BACKUP_HOST = 'd1--ov-gotcha07b.bilivideo.com'

/** Build a `RoomPlayInfoResponse` fixture wrapping the given FLV codec entries. */
function makePlayInfo(
  codec: Array<{
    current_qn?: number
    accept_qn?: number[]
    is_pushing?: boolean
    base_url?: string
    url_info?: Array<{ host?: string; extra?: string }>
  }>
): RoomPlayInfoResponse {
  return {
    code: 0,
    data: {
      live_status: 1,
      playurl_info: {
        playurl: {
          stream: [
            {
              protocol_name: 'http_stream',
              format: [{ format_name: 'flv', codec }],
            },
          ],
        },
      },
    },
  }
}

/** One FLV codec slot served by the primary and backup hosts. */
function flvCodec(baseUrl: string) {
  return {
    current_qn: 250,
    accept_qn: [250],
    is_pushing: true,
    base_url: baseUrl,
    url_info: [
      { host: `http://${PRIMARY_HOST}`, extra: 'ptype=1&order=1' },
      { host: `http://${BACKUP_HOST}`, extra: 'ptype=1&order=2' },
    ],
  }
}

/** A stand-in `mpegts.js` player; `emit` fires the listeners the module registered. */
function fakeMpegtsPlayer(url: string) {
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {}
  return {
    url,
    destroyed: false,
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners[event] ??= []
      listeners[event].push(listener)
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners[event] ?? []) listener(...args)
    },
    attachMediaElement() {},
    load() {},
    pause() {},
    unload() {},
    detachMediaElement() {},
    destroy() {
      this.destroyed = true
    },
  }
}

interface LoadAudioOnlyOptions {
  /** Reply to the n-th (0-based) play-info request; by default each carries a new `/live-bvc/<n>/` path, as B站's do. */
  playInfoForCall?: (call: number) => unknown
  /** How `<audio>.play()` goes for a stream: 'hang' stays pending until paused; 'error' also has its player report one. */
  play?: (url: string) => 'ok' | 'hang' | 'error'
  fakeTimers?: boolean
}

interface ScheduledTimer {
  id: number
  dueAt: number
  delay: number
  fn: () => void
  repeat: boolean
}

/** Load an isolated `audio-only` module instance with mocked DOM, fetch, timers, and `mpegts.js`. */
async function loadAudioOnly(opts: LoadAudioOnlyOptions = {}) {
  const logs: string[] = []
  const createdPlayers: Array<ReturnType<typeof fakeMpegtsPlayer>> = []
  let pendingPlayReject: ((err: unknown) => void) | null = null

  const waiters = new Set<() => void>()
  const notifyWaiters = (): void => {
    for (const check of waiters) check()
  }
  /** Resolve once `ready()` holds, re-checked on every log line and new player. */
  function waitFor(ready: () => boolean): Promise<void> {
    return new Promise(resolve => {
      const check = () => {
        if (!ready()) return
        waiters.delete(check)
        resolve()
      }
      waiters.add(check)
      check()
    })
  }

  let nowMs = 1_000_000
  let nextTimerId = 1
  const scheduledTimers = new Map<number, ScheduledTimer>()
  const schedule = (fn: () => void, delay: number, repeat: boolean): number => {
    const id = nextTimerId++
    scheduledTimers.set(id, { id, dueAt: nowMs + delay, delay, fn, repeat })
    return id
  }
  // Fake timers have numeric ids; Bun's real ones are objects.
  const clearTimer = (id?: number | ReturnType<typeof setTimeout>): void => {
    if (typeof id === 'number') scheduledTimers.delete(id)
    else clearTimeout(id)
  }

  async function flushMicrotasks(ticks = 6): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      await Promise.resolve()
    }
  }

  async function advanceTimersBy(deltaMs: number): Promise<void> {
    const targetMs = nowMs + deltaMs
    while (true) {
      await flushMicrotasks()
      let earliest: ScheduledTimer | undefined
      for (const timer of scheduledTimers.values()) {
        if (timer.dueAt <= targetMs && (!earliest || timer.dueAt < earliest.dueAt)) {
          earliest = timer
        }
      }
      if (!earliest) break
      scheduledTimers.delete(earliest.id)
      nowMs = earliest.dueAt
      if (earliest.repeat) scheduledTimers.set(earliest.id, { ...earliest, dueAt: nowMs + earliest.delay })
      earliest.fn()
    }
    nowMs = targetMs
    await flushMicrotasks()
  }

  const stopPlayback = mock(() => {})
  const saveVolume = mock((_value: number) => {})
  const saveMute = mock((_muted: boolean) => {})
  const livePlayer = {
    getPlayerInfo: () => ({ volume: { value: 80, disabled: false } }),
    stopPlayback,
    reload() {},
    volume: saveVolume,
    mute: saveMute,
  }

  const audioOnlyMode = signal<AudioOnlyMode>('off')
  const audioOnlyActive = signal(false)
  const audioOnlyVolumeSig = signal(1)
  const audioOnlyMutedSig = signal(false)

  // Newest buffered media time (s) as a function of the fake clock; `null` = nothing buffered.
  let bufferedEndAt: (nowMs: number) => number | null = () => null
  const fakeAudio = {
    id: '',
    style: { display: '' },
    get buffered() {
      const end = bufferedEndAt(nowMs)
      return { length: end === null ? 0 : 1, end: () => end ?? 0 }
    },
    volume: 1,
    muted: false,
    paused: true,
    play() {
      this.paused = false
      const player = createdPlayers.at(-1)
      const outcome = opts.play?.(player?.url ?? '') ?? 'ok'
      if (outcome === 'ok') return Promise.resolve()
      return new Promise<void>((_resolve, reject) => {
        pendingPlayReject = reject
        if (outcome === 'error') player?.emit('error', 'NetworkError', 'HttpStatusCodeInvalid')
      })
    },
    pause() {
      this.paused = true
      if (pendingPlayReject) {
        const reject = pendingPlayReject
        pendingPlayReject = null
        reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'))
      }
    },
    removeAttribute() {},
    remove() {},
    toggleAttribute() {
      return false
    },
  }

  const fakeDocument = {
    pictureInPictureElement: null,
    documentElement: {
      classList: {
        toggle() {},
        remove() {},
      },
    },
    head: {
      appendChild() {},
    },
    body: {
      appendChild() {},
    },
    getElementById() {
      return null
    },
    createElement(tag: string) {
      if (tag === 'audio') return fakeAudio
      return { id: '', textContent: '', style: {}, remove() {} }
    },
    addEventListener() {},
    removeEventListener() {},
  }

  const mpegts = {
    Events: { ERROR: 'error', LOADING_COMPLETE: 'loading_complete', MEDIA_INFO: 'media_info' },
    createPlayer(config: { url: string }) {
      const player = fakeMpegtsPlayer(config.url)
      createdPlayers.push(player)
      notifyWaiters()
      return player
    },
  }

  let playInfoCalls = 0
  const playInfoForCall =
    opts.playInfoForCall ?? ((call: number) => makePlayInfo([flvCodec(`/live-bvc/${123 + call}/live_1_2.flv?`)]))

  const mod = await loadWithMocks<typeof import('./audio-only')>(
    new URL('./audio-only.ts', import.meta.url),
    {
      '@preact/signals': {
        effect: (fn: () => void) => {
          fn()
          return () => {}
        },
      },
      $: { unsafeWindow: { livePlayer, mpegts } },
      './api': { ensureRoomId: async () => 959831 },
      './audio-only-supply': audioOnlySupply,
      './audio-only-volume': audioOnlyVolume,
      './const': constants,
      './log': {
        appendLog: (msg: string) => {
          logs.push(msg)
          notifyWaiters()
        },
      },
      './page-visibility': { isTabHidden: () => false },
      './player-dom': {
        ...playerDom,
        getPlayerVideo: () => null,
        getStreamingPlayerVideo: () => null,
        resolveLivePlayer: () => livePlayer,
      },
      './store': {
        audioOnlyActive,
        audioOnlyMode,
        audioOnlyMuted: audioOnlyMutedSig,
        audioOnlyVolume: audioOnlyVolumeSig,
      },
      './utils': utils,
    },
    {
      fetch: async () => Response.json(playInfoForCall(playInfoCalls++)),
      document: fakeDocument,
      Date: { now: () => (opts.fakeTimers ? nowMs : Date.now()) },
      setTimeout: (fn: () => void, ms = 0) =>
        opts.fakeTimers && ms > 0 ? schedule(fn, ms, false) : setTimeout(fn, ms),
      clearTimeout: clearTimer,
      setInterval: opts.fakeTimers ? (fn: () => void, ms = 0) => schedule(fn, ms, true) : setInterval,
      clearInterval: opts.fakeTimers ? clearTimer : clearInterval,
      performance: opts.fakeTimers ? { now: () => nowMs } : performance,
    }
  )
  return {
    mod,
    logs,
    createdPlayers,
    stopPlayback,
    saveVolume,
    saveMute,
    audioOnlyVolume: audioOnlyVolumeSig,
    audioOnlyMuted: audioOnlyMutedSig,
    advanceTimersBy,
    flushMicrotasks,
    getNowMs: () => nowMs,
    waitForLog: (predicate: (msg: string) => boolean) => waitFor(() => logs.some(predicate)),
    waitForPlayers: (count: number) => waitFor(() => createdPlayers.length >= count),
    /** Newest buffered media time (s) as a function of seconds since this call. */
    setBufferedEnd(fn: (s: number) => number) {
      const t0 = nowMs
      bufferedEndAt = now => fn((now - t0) / 1000)
    },
    /** Switch to 仅音频 and start the module. */
    start() {
      audioOnlyMode.value = 'on'
      audioOnlyActive.value = true
      mod.startAudioOnly()
    },
  }
}

/** {@link loadAudioOnly}, started in 仅音频 and engaged. */
async function loadEngaged(opts: LoadAudioOnlyOptions = {}) {
  const harness = await loadAudioOnly(opts)
  harness.start()
  await harness.waitForLog(msg => msg.includes('已开启仅音频模式'))
  return harness
}

describe('extractAudioOnlyStreamUrls', async () => {
  const { mod } = await loadAudioOnly()

  test('accepts low-viewer original-only rooms (accept_qn=[10000]) when is_pushing is true', () => {
    const result = mod.extractAudioOnlyStreamUrls(
      makePlayInfo([
        { ...flvCodec('/live-bvc/750834/live_2159091008_41443140.flv?'), current_qn: 10000, accept_qn: [10000] },
      ])
    )

    expect(result).toEqual([
      `https://${PRIMARY_HOST}/live-bvc/750834/live_2159091008_41443140.flv?ptype=1&order=1`,
      `https://${BACKUP_HOST}/live-bvc/750834/live_2159091008_41443140.flv?ptype=1&order=2`,
    ])
  })

  test('orders hostname CDN edges ahead of raw-IP edges across active codec slots and deduplicates', () => {
    const result = mod.extractAudioOnlyStreamUrls(
      makePlayInfo([
        {
          current_qn: 250,
          accept_qn: [10000, 250],
          is_pushing: true,
          base_url: '/live-bvc/111/live_1_1_1500.flv?',
          url_info: [
            { host: 'http://114.230.222.34:4463', extra: 'ptype=1&order=1' },
            { host: 'http://cn-jsnt-ct-01-32.bilivideo.com:4463', extra: 'ptype=1&order=2' },
            { host: 'https://cn-jsnt-ct-01-32.bilivideo.com:4463', extra: 'ptype=1&order=2' },
          ],
        },
        {
          current_qn: 250,
          accept_qn: [10000, 250],
          is_pushing: true,
          base_url: '/live-bvc/111/live_1_1_1500_prohevc.flv?',
          url_info: [{ host: 'http://cn-jsnt-ct-01-32.bilivideo.com:4463', extra: 'ptype=1&order=1' }],
        },
      ])
    )

    expect(result).toEqual([
      'https://cn-jsnt-ct-01-32.bilivideo.com:4463/live-bvc/111/live_1_1_1500.flv?ptype=1&order=2',
      'https://cn-jsnt-ct-01-32.bilivideo.com:4463/live-bvc/111/live_1_1_1500_prohevc.flv?ptype=1&order=1',
      'https://114.230.222.34:4463/live-bvc/111/live_1_1_1500.flv?ptype=1&order=1',
    ])
  })

  test('skips dead codec slots (is_pushing=false) to reach a later active codec', () => {
    const result = mod.extractAudioOnlyStreamUrls(
      makePlayInfo([
        {
          current_qn: 10000,
          accept_qn: [10000],
          is_pushing: false,
          base_url: '/live-bvc/dead.flv?',
          url_info: [{ host: 'https://d1--cn-gotcha07.bilivideo.com', extra: 'ptype=1' }],
        },
        {
          current_qn: 10000,
          accept_qn: [10000],
          is_pushing: true,
          base_url: '/live-bvc/alive_hevc.flv?',
          url_info: [{ host: 'https://d1--cn-gotcha07b.bilivideo.com', extra: 'ptype=1' }],
        },
      ])
    )

    expect(result).toEqual(['https://d1--cn-gotcha07b.bilivideo.com/live-bvc/alive_hevc.flv?ptype=1'])
  })

  test('skips null entries at every level instead of throwing', () => {
    const codec = flvCodec('/live-bvc/123/live_1_2.flv?')
    const result = mod.extractAudioOnlyStreamUrls({
      code: 0,
      data: {
        live_status: 1,
        playurl_info: {
          playurl: {
            stream: [
              null,
              {
                protocol_name: 'http_stream',
                format: [
                  null,
                  { format_name: 'flv', codec: [null, { ...codec, url_info: [null, ...codec.url_info] }] },
                ],
              },
            ],
          },
        },
      },
    })

    expect(result).toEqual([
      `https://${PRIMARY_HOST}/live-bvc/123/live_1_2.flv?ptype=1&order=1`,
      `https://${BACKUP_HOST}/live-bvc/123/live_1_2.flv?ptype=1&order=2`,
    ])
  })

  test('marks off-air, carousel, or non-pushing rooms as unavailable', () => {
    expect(mod.extractAudioOnlyStreamUrls({ code: 0, data: { live_status: 0 } })).toEqual([])
    expect(mod.extractAudioOnlyStreamUrls({ code: 0, data: { live_status: 2 } })).toEqual([])
    expect(
      mod.extractAudioOnlyStreamUrls(
        makePlayInfo([
          {
            current_qn: 10000,
            accept_qn: [10000],
            is_pushing: false,
            base_url: '/live-bvc/dead.flv?',
            url_info: [{ host: 'https://d1--cn-gotcha07.bilivideo.com', extra: '' }],
          },
        ])
      )
    ).toEqual([])
  })
})

describe('engageAudioOnly candidate failover', () => {
  const PRIMARY_URL = `https://${PRIMARY_HOST}/live-bvc/123/live_1_2.flv?ptype=1&order=1`
  const BACKUP_URL = `https://${BACKUP_HOST}/live-bvc/123/live_1_2.flv?ptype=1&order=2`

  test('falls back to backup CDN host when primary host fails during preroll', async () => {
    const { mod, createdPlayers, stopPlayback, logs } = await loadEngaged({
      play: url => (new URL(url).hostname === PRIMARY_HOST ? 'error' : 'ok'),
    })

    expect(createdPlayers.map(p => p.url)).toEqual([PRIMARY_URL, BACKUP_URL])
    expect(createdPlayers[0]?.destroyed).toBe(true)
    expect(createdPlayers[1]?.destroyed).toBe(false)
    expect(stopPlayback).toHaveBeenCalledTimes(1)
    expect(logs).toContain('🎧 已开启仅音频模式')

    mod.stopAudioOnly()
  })

  test('falls back to backup CDN host when primary host hangs past its attempt timeout', async () => {
    const { mod, createdPlayers, stopPlayback, logs, start, waitForPlayers, advanceTimersBy } = await loadAudioOnly({
      fakeTimers: true,
      play: url => (new URL(url).hostname === PRIMARY_HOST ? 'hang' : 'ok'),
    })
    start()

    await waitForPlayers(1)
    expect(createdPlayers).toHaveLength(1)
    expect(createdPlayers[0]?.destroyed).toBe(false)

    // 2 candidates share the 10_000ms SWAP_TIMEOUT_MS budget → primary times out at 5000ms.
    await advanceTimersBy(5000)

    expect(createdPlayers.map(p => p.url)).toEqual([PRIMARY_URL, BACKUP_URL])
    expect(createdPlayers[0]?.destroyed).toBe(true)
    expect(createdPlayers[1]?.destroyed).toBe(false)
    expect(stopPlayback).toHaveBeenCalledTimes(1)
    expect(logs).toContain('🎧 已开启仅音频模式')

    mod.stopAudioOnly()
  })

  test('destroys all candidate players and fails within SWAP_TIMEOUT_MS when all hosts hang', async () => {
    const { mod, createdPlayers, stopPlayback, logs, start, waitForPlayers, advanceTimersBy, getNowMs } =
      await loadAudioOnly({ fakeTimers: true, play: () => 'hang' })
    const startMs = getNowMs()
    start()

    await waitForPlayers(1)
    await advanceTimersBy(5000)
    expect(createdPlayers).toHaveLength(2)
    expect(createdPlayers[0]?.destroyed).toBe(true)
    expect(createdPlayers[1]?.destroyed).toBe(false)

    await advanceTimersBy(5000)
    expect(getNowMs() - startMs).toBeLessThanOrEqual(10_000)
    expect(createdPlayers[1]?.destroyed).toBe(true)
    expect(stopPlayback).not.toHaveBeenCalled()
    expect(logs).toContain('⚠️ 仅音频模式启动失败：仅音频流未能开始播放')

    mod.stopAudioOnly()
  })

  test('does not advance to backup candidate when stopAudioOnly runs mid-preroll', async () => {
    const { mod, createdPlayers, stopPlayback, start, waitForPlayers, flushMicrotasks } = await loadAudioOnly({
      play: () => 'hang',
    })
    start()

    await waitForPlayers(1)
    expect(createdPlayers).toHaveLength(1)

    mod.stopAudioOnly()
    await flushMicrotasks()

    expect(createdPlayers).toHaveLength(1)
    expect(createdPlayers[0]?.destroyed).toBe(true)
    expect(stopPlayback).not.toHaveBeenCalled()
  })

  test('rotates away from the failed primary CDN host when recovering from a mid-stream drop', async () => {
    const { mod, createdPlayers, logs, advanceTimersBy } = await loadEngaged({ fakeTimers: true })
    expect(createdPlayers).toHaveLength(1)
    expect(new URL(createdPlayers[0]?.url ?? '').hostname).toBe(PRIMARY_HOST)

    createdPlayers[0]?.emit('error', 'NetworkError', 'UnrecoverableEarlyEof')
    expect(logs.some(msg => msg.includes('第 1/20 次重连'))).toBe(true)

    await advanceTimersBy(2000)

    expect(createdPlayers).toHaveLength(2)
    expect(new URL(createdPlayers[1]?.url ?? '').hostname).toBe(BACKUP_HOST)

    mod.stopAudioOnly()
  })
})

describe('supply check', () => {
  // Room 26832833: the avc FLV edge fed 0.80–0.96x for minutes while the hevc FLV kept up.
  const AVC = 'live_1_2500.flv'
  const HEVC = 'live_1_minihevc.flv'
  const bothTranscodes = (call: number) =>
    makePlayInfo([flvCodec(`/live-bvc/${100 + call}/${AVC}?`), flvCodec(`/live-bvc/${200 + call}/${HEVC}?`)])

  test('switches to another transcode once the playing one falls behind real time', async () => {
    const { mod, createdPlayers, logs, setBufferedEnd, waitForPlayers, advanceTimersBy } = await loadEngaged({
      fakeTimers: true,
      playInfoForCall: bothTranscodes,
    })
    expect(createdPlayers[0]?.url).toContain(AVC)

    setBufferedEnd(s => 9 + 0.82 * s)
    await advanceTimersBy(20_000)
    await waitForPlayers(2)

    expect(logs.some(msg => msg.includes('跟不上直播') && msg.includes('正在切换到其他音频流'))).toBe(true)
    expect(createdPlayers[0]?.destroyed).toBe(true)
    expect(createdPlayers[1]?.url).toContain(HEVC)

    // The new transcode keeps pace, so it stays.
    setBufferedEnd(s => 9 + s)
    await advanceTimersBy(300_000)
    expect(createdPlayers).toHaveLength(2)

    mod.stopAudioOnly()
  })

  test.each([
    ['an error', { code: -500, message: 'busy' }, 'code=-500'],
    ['an off-air reply', { code: 0, data: { live_status: 0 } }, '直播流暂不可用'],
  ])('retries a lag switch whose play-info request gets %s', async (_label, failedReply, ladderReason) => {
    const { mod, createdPlayers, setBufferedEnd, waitForLog, waitForPlayers, advanceTimersBy } = await loadEngaged({
      fakeTimers: true,
      playInfoForCall: call => (call === 1 ? failedReply : bothTranscodes(call)),
    })

    setBufferedEnd(s => 9 + 0.82 * s)
    await advanceTimersBy(20_000)
    await waitForLog(msg => msg.includes(ladderReason) && msg.includes('重连'))
    await advanceTimersBy(5_000)
    await waitForPlayers(2)

    expect(createdPlayers[1]?.url).toContain(HEVC)

    mod.stopAudioOnly()
  })

  test('stays on the only transcode when it lags, without reconnect churn', async () => {
    const { mod, createdPlayers, logs, setBufferedEnd, advanceTimersBy } = await loadEngaged({ fakeTimers: true })

    setBufferedEnd(s => 9 + 0.82 * s)
    await advanceTimersBy(300_000)

    expect(logs.filter(msg => msg.includes('跟不上直播'))).toEqual([expect.stringContaining('没有其他音频流可切换')])
    expect(createdPlayers).toHaveLength(1)

    mod.stopAudioOnly()
  })

  test('leaves a real-time stream with network stalls alone', async () => {
    const { mod, createdPlayers, logs, setBufferedEnd, advanceTimersBy } = await loadEngaged({
      fakeTimers: true,
      playInfoForCall: bothTranscodes,
    })

    // Stalls 1.1 s every 10 s, then bursts back.
    setBufferedEnd(s => 9 + s - Math.min(s % 10, 1.1))
    await advanceTimersBy(300_000)

    expect(logs.some(msg => msg.includes('跟不上直播'))).toBe(false)
    expect(createdPlayers).toHaveLength(1)

    mod.stopAudioOnly()
  })
})

describe('persistAudioOnlyVolume', () => {
  test('saves the level (as 0–100) and mute into B站 player settings', async () => {
    const { mod, saveVolume, saveMute, audioOnlyVolume, audioOnlyMuted } = await loadAudioOnly()
    audioOnlyVolume.value = 0.354
    audioOnlyMuted.value = true

    mod.persistAudioOnlyVolume()

    expect(saveVolume.mock.calls).toEqual([[35]])
    expect(saveMute.mock.calls).toEqual([[true]])
  })

  test('engaging never writes the captured level back', async () => {
    const { mod, saveVolume, saveMute, audioOnlyVolume } = await loadEngaged()

    expect(audioOnlyVolume.value).toBe(0.8)
    expect(saveVolume).not.toHaveBeenCalled()
    expect(saveMute).not.toHaveBeenCalled()

    mod.stopAudioOnly()
  })
})
