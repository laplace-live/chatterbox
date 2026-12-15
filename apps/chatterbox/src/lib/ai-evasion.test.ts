import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as constants from './const'
import * as utils from './utils'
import * as wrap from './wrap'

async function loadAiEvasion(opts: { maxUnits?: number; sensitiveWords?: unknown; failChunkAt?: number } = {}) {
  const aiEvasion = signal(true)
  const danmakuMaxUnits = signal(opts.maxUnits ?? 80)
  const invisibleChar = signal('\u00AD')
  const sent: string[] = []
  const logs: string[] = []
  const enqueueDanmaku = async (
    message: string,
    _roomId: number,
    _csrf: string,
    _priority: number,
    _source: string,
    guard?: () => boolean
  ) => {
    if (guard && !guard()) return { success: false, cancelled: true, message, isEmoticon: false }
    const idx = sent.length
    sent.push(message)
    if (opts.failChunkAt === idx) return { success: false, message, isEmoticon: false, error: 'f' }
    return { success: true, message, isEmoticon: false }
  }
  const fetch = async () =>
    Response.json({
      completion: opts.sensitiveWords
        ? { hasSensitiveContent: true, sensitiveWords: opts.sensitiveWords }
        : { hasSensitiveContent: false },
    })
  const mod = await loadWithMocks<typeof import('./ai-evasion')>(
    new URL('./ai-evasion.ts', import.meta.url),
    {
      './const': constants,
      './emoticon': { isEmoticonUnique: () => false },
      './log': {
        appendLog: (line: string) => {
          logs.push(line)
        },
      },
      './send-queue': { enqueueDanmaku, SendPriority: { MANUAL: 2 } },
      './store': { aiEvasion, danmakuMaxUnits, invisibleChar },
      './utils': utils,
      './wrap': wrap,
    },
    { fetch }
  )
  return { mod, sent, logs }
}

describe('splitEvadedMessage', () => {
  test('keeps evaded text intact when still within maxUnits', async () => {
    const { mod } = await loadAiEvasion()
    // 78 ASCII (78) + '\u00AD' (2) = 80 units.
    expect(mod.splitEvadedMessage(`a\u00ADb${'x'.repeat(76)}`, 80)).toHaveLength(1)
    expect(mod.splitEvadedMessage(`【${'好'.repeat(38)}】`, 80)).toEqual([`【${'好'.repeat(38)}】`])
    expect(mod.splitEvadedMessage(`【${'x'.repeat(76)}】`, 80)).toEqual([`【${'x'.repeat(76)}】`])
  })

  test('splits plain and 【】-wrapped overflow so every chunk stays within maxUnits', async () => {
    const { mod } = await loadAiEvasion()
    const plain = mod.splitEvadedMessage('好'.repeat(42), 80)
    expect(plain).toEqual(['好'.repeat(40), '好'.repeat(2)])

    const wrapped = mod.splitEvadedMessage(`【${'好'.repeat(40)}】`, 80)
    expect(wrapped).toEqual([`【${'好'.repeat(38)}】`, `【${'好'.repeat(2)}】`])
    for (const chunk of wrapped) {
      expect(utils.getDanmakuUnits(chunk)).toBeLessThanOrEqual(80)
    }

    // Separate bracketed phrases in one message are not a single outer wrapper.
    const multiGroup = `【甲乙】${'好'.repeat(36)}【丙丁】`
    expect(mod.splitEvadedMessage(multiGroup, 80)).toEqual([`【甲乙】${'好'.repeat(36)}`, '【丙丁】'])
  })
})

describe('tryAiEvasion overflow splitting', () => {
  test('splits retries only when inserted invisible chars push a full-length message past danmakuMaxUnits', async () => {
    const { mod, sent } = await loadAiEvasion({ maxUnits: 80, sensitiveWords: ['敏感词'] })
    const message = `${'啊'.repeat(37)}敏感词`
    const result = await mod.tryAiEvasion(message, 100, 'csrf', '', 'manual')
    expect(result.success).toBe(true)
    expect(sent).toHaveLength(2)
    for (const chunk of sent) {
      expect(utils.getDanmakuUnits(chunk)).toBeLessThanOrEqual(80)
    }
  })

  test('a failing guard stops the retry before it posts', async () => {
    const { mod, sent } = await loadAiEvasion({ sensitiveWords: ['敏感词'] })
    const result = await mod.tryAiEvasion('有敏感词', 100, 'csrf', '', 'laplace-chat', () => false)
    expect(result).toMatchObject({ success: false, cancelled: true })
    expect(sent).toEqual([])
  })

  test('stops and reports failure if a split evasion chunk is rejected', async () => {
    const { mod, sent } = await loadAiEvasion({ maxUnits: 80, sensitiveWords: ['敏感词'], failChunkAt: 0 })
    const message = `${'啊'.repeat(37)}敏感词`
    const result = await mod.tryAiEvasion(message, 100, 'csrf', '', 'manual')
    expect(result).toMatchObject({ success: false, error: 'f' })
    expect(sent).toHaveLength(1)
  })
})

describe('tryAiEvasion audit replies', () => {
  test('sensitiveWords that is not a list of non-empty strings detects nothing', async () => {
    for (const sensitiveWords of ['敏感词', ['敏感词', ''], ['敏感词', 1]]) {
      const { mod, sent, logs } = await loadAiEvasion({ sensitiveWords })
      expect(await mod.tryAiEvasion('有敏感词', 100, 'csrf', '', 'manual')).toEqual({ success: false })
      expect(sent).toEqual([])
      expect(logs.at(-1)).toBe('⚠️ 无法检测到敏感词，请手动检查')
    }
  })
})
