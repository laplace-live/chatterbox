import { expect, test } from 'bun:test'
import * as signals from '@preact/signals'

import type { RemoteKeywords, ReplacementRule } from './store'

import { loadWithMocks } from '../testing/load-with-mocks'

test('applyReplacements reactively tracks remote/local global & room rules by priority', async () => {
  const store = {
    cachedRoomId: signals.signal<number | null>(null),
    localGlobalRules: signals.signal<ReplacementRule[]>([]),
    localRoomRules: signals.signal<Record<string, ReplacementRule[]>>({}),
    remoteKeywords: signals.signal<RemoteKeywords | null>(null),
    remoteRulesEnabled: signals.signal(false),
  }
  const { applyReplacements } = await loadWithMocks<typeof import('./replacement')>(
    new URL('./replacement.ts', import.meta.url),
    { '@preact/signals': signals, './store': store }
  )
  store.remoteKeywords.value = {
    global: { keywords: { 甲: '云全局', 乙: '云乙' } },
    rooms: [{ room: '100', keywords: { 甲: '云房间' } }],
  }
  expect(applyReplacements('甲 乙')).toBe('甲 乙')

  store.remoteRulesEnabled.value = true
  expect(applyReplacements('甲 乙')).toBe('云全局 云乙')

  store.cachedRoomId.value = 100
  expect(applyReplacements('甲 乙')).toBe('云房间 云乙')

  store.localGlobalRules.value = [{ from: '甲', to: '本地全局' }]
  expect(applyReplacements('甲 乙')).toBe('本地全局 云乙')

  store.localRoomRules.value = { '100': [{ from: '甲', to: '本地房间' }] }
  expect(applyReplacements('甲 乙')).toBe('本地房间 云乙')

  store.remoteRulesEnabled.value = false
  expect(applyReplacements('甲 乙')).toBe('本地房间 乙')
})
