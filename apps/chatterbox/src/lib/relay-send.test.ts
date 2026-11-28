import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import type { SendDanmakuResult } from './api'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as utils from './utils'
import * as wrap from './wrap'

/** relay-send with a stub queue that takes `sendMs` per post and records what posted, in order. */
async function loadRelaySend(sendMs: number) {
  const posted: string[] = []
  const enqueueDanmaku = async (message: string): Promise<SendDanmakuResult> => {
    await new Promise(resolve => setTimeout(resolve, sendMs))
    posted.push(message)
    return { success: true, message, isEmoticon: false }
  }
  const relaySend = await loadWithMocks<typeof import('./relay-send')>(new URL('./relay-send.ts', import.meta.url), {
    './ai-evasion': { tryAiEvasion: async () => ({ success: false }) },
    './log': { appendLog: () => {} },
    './replacement': { applyReplacements: (text: string) => text },
    './send-queue': { enqueueDanmaku, SendPriority: { MANUAL: 2 } },
    './store': { danmakuMaxUnits: signal(10) },
    './utils': utils,
    './wrap': wrap,
  })
  return { relaySend, posted }
}

const options = { roomId: 1, csrfToken: 'csrf', label: '测试', source: 'superchat', wrapBrackets: true } as const

describe('relayText', () => {
  test('relays started together post one after the other, never interleaved', async () => {
    const { relaySend, posted } = await loadRelaySend(5)
    // A 10-unit cap less the 【】 leaves 3 characters per segment, so each text splits in three.
    const [a, b] = await Promise.all([
      relaySend.relayText('甲甲甲甲乙乙乙乙', options),
      relaySend.relayText('丙丙丙丙丁丁丁丁', options),
    ])
    expect([a.status, b.status]).toEqual(['sent', 'sent'])
    expect(posted).toEqual(['【甲甲甲】', '【甲乙乙】', '【乙乙】', '【丙丙丙】', '【丙丁丁】', '【丁丁】'])
  })
})
