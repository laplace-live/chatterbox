import { describe, expect, test } from 'bun:test'
import * as signals from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as autoSeekRate from './auto-seek-rate'

/** A paused media element stand-in that counts the listeners on it. */
function fakeMedia() {
  const listeners = new Map<string, Set<unknown>>()
  return {
    buffered: { length: 0, start: () => 0, end: () => 0 },
    paused: true,
    playbackRate: 1,
    currentTime: 0,
    addEventListener(type: string, listener: unknown) {
      const forType = listeners.get(type) ?? new Set()
      forType.add(listener)
      listeners.set(type, forType)
    },
    removeEventListener(type: string, listener: unknown) {
      listeners.get(type)?.delete(listener)
    },
    listenerCount() {
      let count = 0
      for (const forType of listeners.values()) count += forType.size
      return count
    },
  }
}

/** auto-seek, enabled, over a mounted page `<video>` and audio-only `<audio>`. */
async function loadAutoSeek() {
  const video = fakeMedia()
  const audio = fakeMedia()
  const audioOnlyActive = signals.signal(false)
  const mod = await loadWithMocks<typeof import('./auto-seek')>(
    new URL('./auto-seek.ts', import.meta.url),
    {
      '@preact/signals': signals,
      './auto-seek-rate': autoSeekRate,
      './page-visibility': { isTabHidden: () => false },
      './player-dom': { getAudioOnlyElement: () => audio, getPlayerVideo: () => video },
      './store': {
        audioOnlyActive,
        autoSeekAvoidPops: signals.signal(true),
        autoSeekBufferThreshold: signals.signal(1.7),
        autoSeekCurrentBufferLen: signals.signal(0),
        autoSeekCurrentBufferLow: signals.signal(0),
        autoSeekCurrentRate: signals.signal(1),
        autoSeekEnabled: signals.signal(true),
        autoSeekWhenHidden: signals.signal(false),
      },
    },
    {
      document: { documentElement: {}, addEventListener() {}, removeEventListener() {} },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
    }
  )
  return { mod, video, audio, audioOnlyActive }
}

describe('仅音频 flip', () => {
  test('moves the seeker to the new target while running', async () => {
    const { mod, video, audio, audioOnlyActive } = await loadAutoSeek()
    mod.startAutoSeek()
    expect(video.listenerCount()).toBeGreaterThan(0)

    audioOnlyActive.value = true

    expect(video.listenerCount()).toBe(0)
    expect(audio.listenerCount()).toBeGreaterThan(0)
    mod.stopAutoSeek()
  })

  test('attaches nothing after stopAutoSeek', async () => {
    const { mod, video, audio, audioOnlyActive } = await loadAutoSeek()
    mod.startAutoSeek()
    mod.stopAutoSeek()

    audioOnlyActive.value = true
    expect(audio.listenerCount()).toBe(0)

    audioOnlyActive.value = false
    expect(video.listenerCount()).toBe(0)
  })
})
