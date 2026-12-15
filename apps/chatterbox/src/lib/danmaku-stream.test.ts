import { describe, expect, setSystemTime, test } from 'bun:test'

import type { DanmakuEvent } from './danmaku-stream'

import {
  createDomFallbackGate,
  danmakuFromMessage,
  findRecentDanmaku,
  isEmoteDanmaku,
  isValidDanmakuClassList,
  subscribeDanmaku,
} from './danmaku-stream'
import { installLiveMessageTap, onLiveMessage } from './live-messages'

/** B站 marks emote danmaku `data-type="1"`; text danmaku stay `"0"` even when made of inline emoji. */
describe('isEmoteDanmaku', () => {
  test('emote danmaku', () => {
    expect(isEmoteDanmaku({ dataset: { type: '1', danmaku: '应援' } })).toBe(true)
  })

  test('text danmaku, with or without inline emoji', () => {
    expect(isEmoteDanmaku({ dataset: { type: '0', danmaku: '这就是烂梗' } })).toBe(false)
    expect(isEmoteDanmaku({ dataset: { type: '0', danmaku: '哈哈[花]' } })).toBe(false)
    expect(isEmoteDanmaku({ dataset: { type: '0', danmaku: '[花]' } })).toBe(false)
  })

  test('rows without data-type (gift, welcome, system)', () => {
    expect(isEmoteDanmaku({ dataset: {} })).toBe(false)
  })
})

const json = { parse: JSON.parse }
installLiveMessageTap(json)

interface DanmuOptions {
  text?: string
  uid?: number
  uname?: string
  dmType?: number
  emote?: unknown
  extra?: Record<string, unknown>
  ct?: string
}

/** A `DANMU_MSG` shaped like the socket's, parsed through the tapped JSON.parse. */
function socketDanmaku(options: DanmuOptions = {}): DanmakuEvent | null {
  const { text = '好耶', uid = 42, uname = '观众', dmType = 0, emote = '{}', extra = {}, ct = 'A1B2C3' } = options
  const extraJson = JSON.stringify({ dm_type: dmType, content: text, ...extra })
  const meta: unknown[] = [
    0,
    1,
    25,
    16777215,
    1795880000000,
    1795880000,
    0,
    '1a2b3c4d',
    0,
    0,
    0,
    '',
    dmType,
    emote,
    '{}',
  ]
  meta.push({ extra: extraJson, mode: 0, user: null })
  const info: unknown[] = [
    meta,
    text,
    [uid, uname, 0, 0, 0, 10000, 1, ''],
    null,
    [0, 0, 0, '', 0],
    ['', ''],
    0,
    0,
    null,
  ]
  info.push({ ts: 1795880000, ct }, 0, 0, null, null, 0, 70, [0], null)
  return parseDanmu({ cmd: 'DANMU_MSG', dm_v2: '', info })
}

/** What {@link danmakuFromMessage} makes of `payload` once it passes through the tapped JSON.parse. */
function parseDanmu(payload: unknown): DanmakuEvent | null {
  let event: DanmakuEvent | null = null
  const off = onLiveMessage('DANMU_MSG', msg => {
    event = danmakuFromMessage(msg)
  })
  json.parse(JSON.stringify(payload))
  off()
  return event
}

describe('danmakuFromMessage', () => {
  test('text danmaku', () => {
    expect(socketDanmaku()).toEqual({
      text: '好耶',
      uname: '观众',
      uid: '42',
      isReply: false,
      replyUname: null,
      isEmote: false,
      emoticonUnique: null,
      ct: 'A1B2C3',
    })
  })

  test('reply keeps the target, not the sender', () => {
    const event = socketDanmaku({ text: '你好', extra: { reply_mid: 99, reply_uname: '被回复的人' } })
    expect(event?.isReply).toBe(true)
    expect(event?.replyUname).toBe('被回复的人')
    expect(event?.uname).toBe('观众')
  })

  test('大表情 carries its emoticon_unique', () => {
    const emote = { emoticon_unique: 'room_42_8', bulge_display: 1, url: 'https://i0.hdslb.com/x.png' }
    const event = socketDanmaku({ text: '应援', dmType: 1, emote })
    expect(event?.text).toBe('应援')
    expect(event?.isEmote).toBe(true)
    expect(event?.emoticonUnique).toBe('room_42_8')
  })

  test('strip emotes are emotes too', () => {
    const event = socketDanmaku({
      text: '[打call]',
      dmType: 1,
      emote: { emoticon_unique: 'official_147', bulge_display: 0 },
    })
    expect(event?.isEmote).toBe(true)
    expect(event?.emoticonUnique).toBe('official_147')
  })

  test('text danmaku never borrow an emote id', () => {
    const event = socketDanmaku({ dmType: 0, emote: { emoticon_unique: 'room_42_8', bulge_display: 1 } })
    expect(event?.emoticonUnique).toBeNull()
    expect(event?.isEmote).toBe(false)
  })

  test('a masked sender has no uid', () => {
    const event = socketDanmaku({ uid: 0, uname: '观***' })
    expect(event?.uid).toBeNull()
    expect(event?.uname).toBe('观***')
  })

  test('an unknown shape yields nothing', () => {
    expect(parseDanmu({ cmd: 'DANMU_MSG', info: [[], 123, [1, 'a']] })).toBeNull()
  })
})

describe('createDomFallbackGate', () => {
  test('never falls back once the socket delivered danmaku', () => {
    let now = 0
    const gate = createDomFallbackGate(() => now)
    gate.socketDanmaku()
    for (; now < 60_000; now += 1000) expect(gate.unmatchedRow()).toBe(false)
  })

  test('a load-time history burst does not trip it', () => {
    let now = 0
    const gate = createDomFallbackGate(() => now)
    for (let i = 0; i < 10; i++) expect(gate.unmatchedRow()).toBe(false)
    now = 5000
    expect(gate.unmatchedRow()).toBe(false)
  })

  test('rows that keep arriving without socket danmaku switch to the DOM', () => {
    let now = 0
    const gate = createDomFallbackGate(() => now)
    for (let i = 0; i < 4; i++, now += 4000) expect(gate.unmatchedRow()).toBe(false)
    expect(gate.unmatchedRow()).toBe(true)
    gate.socketDanmaku()
    expect(gate.unmatchedRow()).toBe(false)
  })
})

/** B站 adds `chat-emoticon` (+ `bulge-emoticon` for 大表情) to emote rows; bubbles add their own classes. */
describe('isValidDanmakuClassList', () => {
  test('plain, bubble and emote rows are viewer danmaku', () => {
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item'])).toBe(true)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'has-bubble'])).toBe(true)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'chat-colorful-bubble', 'has-bubble'])).toBe(true)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'chat-emoticon'])).toBe(true)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'chat-emoticon', 'bulge-emoticon'])).toBe(true)
    expect(
      isValidDanmakuClassList(['chat-item', 'danmaku-item', 'chat-emoticon', 'bulge-emoticon', 'has-bubble'])
    ).toBe(true)
  })

  test('other rows are not', () => {
    expect(isValidDanmakuClassList(['chat-item', 'gift-item'])).toBe(false)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'cny2026-star'])).toBe(false)
    expect(isValidDanmakuClassList(['chat-item', 'danmaku-item', 'chat-colorful-bubble'])).toBe(false)
  })
})

/** The player's right-click menu names a danmaku by its text alone. */
describe('findRecentDanmaku', () => {
  // No chat list here, so the stream reads the socket alone.
  function withStream(run: () => void): void {
    Reflect.set(globalThis, 'document', { querySelector: () => null })
    const stop = subscribeDanmaku({})
    try {
      run()
    } finally {
      stop()
      setSystemTime()
      Reflect.deleteProperty(globalThis, 'document')
    }
  }

  const emote = { emoticon_unique: 'room_42_8', bulge_display: 1 }

  test('names the danmaku with that text', () => {
    withStream(() => {
      socketDanmaku({ text: '应援', dmType: 1, emote, ct: 'E1' })
      expect(findRecentDanmaku('应援')?.emoticonUnique).toBe('room_42_8')
    })
  })

  test('the same danmaku sent by several viewers stays one answer', () => {
    withStream(() => {
      socketDanmaku({ text: '应援', dmType: 1, emote, ct: 'E1', uid: 1 })
      socketDanmaku({ text: '应援', dmType: 1, emote, ct: 'E2', uid: 2 })
      expect(findRecentDanmaku('应援')?.emoticonUnique).toBe('room_42_8')
    })
  })

  test('an emote and its name typed out, both on screen, read as plain text', () => {
    withStream(() => {
      socketDanmaku({ text: '应援', ct: 'T1' })
      socketDanmaku({ text: '应援', dmType: 1, emote, ct: 'E1' })
      expect(findRecentDanmaku('应援')).toBeNull()
    })
  })

  test('a reply and a plain message with the same text read as plain text', () => {
    withStream(() => {
      socketDanmaku({ text: '你好', ct: 'P1' })
      socketDanmaku({ text: '你好', extra: { reply_mid: 99, reply_uname: '被回复的人' }, ct: 'R1' })
      expect(findRecentDanmaku('你好')).toBeNull()
    })
  })

  test('a match that has left the screen no longer competes', () => {
    withStream(() => {
      setSystemTime(new Date(0))
      socketDanmaku({ text: '应援', ct: 'T1' })
      setSystemTime(new Date(60_000))
      socketDanmaku({ text: '应援', dmType: 1, emote, ct: 'E1' })
      expect(findRecentDanmaku('应援')?.emoticonUnique).toBe('room_42_8')
    })
  })
})
