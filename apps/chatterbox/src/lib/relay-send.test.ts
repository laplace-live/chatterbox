import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import type { TryAiEvasionResult } from './ai-evasion'
import type { SendDanmakuResult } from './api'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as utils from './utils'
import * as wrap from './wrap'

interface StubOptions {
  /** How long each post takes. */
  sendMs?: number
  /** Whether B站 accepts a post; every post goes through by default. */
  accept?: (message: string) => boolean
  evasion?: TryAiEvasionResult
}

/** relay-send with a stub queue that records what B站 accepted, in order. */
async function loadRelaySend({ sendMs = 0, accept = () => true, evasion = { success: false } }: StubOptions = {}) {
  const posted: string[] = []
  const enqueueDanmaku = async (message: string): Promise<SendDanmakuResult> => {
    await new Promise(resolve => setTimeout(resolve, sendMs))
    if (!accept(message)) return { success: false, message, isEmoticon: false, error: 'k' }
    posted.push(message)
    return { success: true, message, isEmoticon: false }
  }
  const relaySend = await loadWithMocks<typeof import('./relay-send')>(new URL('./relay-send.ts', import.meta.url), {
    './ai-evasion': { tryAiEvasion: async () => evasion },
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
    const { relaySend, posted } = await loadRelaySend({ sendMs: 5 })
    // A 10-unit cap less the 【】 leaves 3 characters per segment, so each text splits in three.
    const [a, b] = await Promise.all([
      relaySend.relayText('甲甲甲甲乙乙乙乙', options),
      relaySend.relayText('丙丙丙丙丁丁丁丁', options),
    ])
    expect([a.status, b.status]).toEqual(['sent', 'sent'])
    expect(posted).toEqual(['【甲甲甲】', '【甲乙乙】', '【乙乙】', '【丙丙丙】', '【丙丁丁】', '【丁丁】'])
  })

  test('reports every accepted post as it lands', async () => {
    const { relaySend } = await loadRelaySend()
    let reported = 0
    const result = await relaySend.relayText('甲甲甲甲乙乙乙乙', { ...options, onPosted: () => reported++ })
    expect(result).toMatchObject({ status: 'sent', sent: 3, total: 3 })
    expect(reported).toBe(3)
  })

  test('a segment AI evasion posted only part of counts as partial', async () => {
    const { relaySend } = await loadRelaySend({ accept: () => false, evasion: { success: false, posted: 1 } })
    let reported = 0
    const result = await relaySend.relayText('甲甲甲', { ...options, onPosted: () => reported++ })
    expect(result).toMatchObject({ status: 'partial', sent: 0, total: 1 })
    expect(reported).toBe(1)
  })
})
