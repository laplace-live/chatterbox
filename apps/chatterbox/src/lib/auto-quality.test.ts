import { describe, expect, mock, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as utils from './utils'

/** auto-quality over a `livePlayer` reporting `info`, watched by the real `watchPlayerMount`. */
async function loadAutoQuality(info: unknown) {
  let video: object | null = null
  const mutationCallbacks = new Set<() => void>()
  class FakeMutationObserver {
    readonly callback: () => void
    constructor(callback: () => void) {
      this.callback = callback
    }
    observe() {
      mutationCallbacks.add(this.callback)
    }
    disconnect() {
      mutationCallbacks.delete(this.callback)
    }
  }
  const playerDom = await loadWithMocks<typeof import('./player-dom')>(
    new URL('./player-dom.ts', import.meta.url),
    { './utils': utils },
    { document: { documentElement: {}, querySelector: () => video }, MutationObserver: FakeMutationObserver }
  )

  const switchQuality = mock((_qn: string) => {})
  const mod = await loadWithMocks<typeof import('./auto-quality')>(new URL('./auto-quality.ts', import.meta.url), {
    $: { unsafeWindow: { livePlayer: { getPlayerInfo: () => info, switchQuality } } },
    './log': { appendLog: () => {} },
    './player-dom': playerDom,
    './store': { audioOnlyActive: signal(false), autoQualityEnabled: signal(true) },
    './utils': utils,
  })
  return {
    mod,
    switchQuality,
    /** Mount the player `<video>` and fire the DOM mutation that brings it in. */
    mountVideo() {
      video = {}
      for (const callback of mutationCallbacks) callback()
    },
  }
}

describe('startAutoQuality', () => {
  test('skips a null quality candidate and still switches to the top one', async () => {
    const { mod, switchQuality, mountVideo } = await loadAutoQuality({
      quality: '250',
      qualityCandidates: [null, { qn: '10000', desc: '原画' }, { qn: '250', desc: '超清' }],
    })
    mod.startAutoQuality()

    mountVideo()

    expect(switchQuality.mock.calls).toEqual([['10000']])
    mod.stopAutoQuality()
  })
})
