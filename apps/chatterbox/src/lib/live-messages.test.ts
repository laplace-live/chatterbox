import { afterEach, describe, expect, spyOn, test } from 'bun:test'

import type { LiveMessageMap } from './live-messages'

import { getLiveMessageStats, installLiveMessageTap, onLiveMessage } from './live-messages'

const json = { parse: JSON.parse }
installLiveMessageTap(json)

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function collect<K extends keyof LiveMessageMap>(cmd: K): LiveMessageMap[K][] {
  const seen: LiveMessageMap[K][] = []
  cleanups.push(onLiveMessage(cmd, msg => seen.push(msg)))
  return seen
}

describe('installLiveMessageTap', () => {
  test('returns exactly what JSON.parse returns, reviver included', () => {
    expect(json.parse('{"a":[1,{"b":null}]}')).toEqual({ a: [1, { b: null }] })
    expect(json.parse('{"a":1,"b":2}', (key, value) => (key === 'a' ? 10 : value))).toEqual({ a: 10, b: 2 })
    expect(json.parse('"text"')).toBe('text')
  })

  test('counts every socket command for the debug readout', () => {
    const before = getLiveMessageStats()
    json.parse(JSON.stringify({ cmd: 'INTERACT_WORD_V2', data: {} }))
    json.parse(JSON.stringify({ cmd: 'DANMU_MSG:3:7:1:1:1:1', info: [[], '大弹幕', [2, 'b']] }))
    json.parse('{"no":"cmd"}')
    const after = getLiveMessageStats()
    expect(after.installed).toBe(true)
    expect(after.commands - before.commands).toBe(2)
    expect(after.lastAt).not.toBeNull()
    const count = (stats: typeof after, cmd: string) => stats.byCmd.find(([name]) => name === cmd)?.[1] ?? 0
    expect(count(after, 'DANMU_MSG') - count(before, 'DANMU_MSG')).toBe(1)
    expect(count(after, 'INTERACT_WORD_V2') - count(before, 'INTERACT_WORD_V2')).toBe(1)
  })

  test('rethrows parse errors untouched', () => {
    expect(() => json.parse('{bad')).toThrow(SyntaxError)
  })

  test('routes socket commands by cmd', () => {
    const danmaku = collect('DANMU_MSG')
    const superChats = collect('SUPER_CHAT_MESSAGE')
    const deletes = collect('SUPER_CHAT_MESSAGE_DELETE')
    json.parse(JSON.stringify({ cmd: 'DANMU_MSG', info: [[], '好耶', [1, 'a']] }))
    json.parse(JSON.stringify({ cmd: 'DANMU_MSG:3:7:1:1:1:1', info: [[], '大弹幕', [2, 'b']] }))
    json.parse(JSON.stringify({ cmd: 'SUPER_CHAT_MESSAGE', data: { id: 7, message: 'SC' } }))
    json.parse(JSON.stringify({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', data: { ids: [7] } }))
    expect(danmaku.map(msg => msg.info[1])).toEqual(['好耶', '大弹幕'])
    expect(superChats.map(msg => msg.data.id)).toEqual([7])
    expect(deletes.map(msg => msg.data.ids)).toEqual([[7]])
  })

  test('routes paid-event commands that carry data', () => {
    const cmds = [
      'SEND_GIFT',
      'SEND_GIFT_V2',
      'USER_TOAST_MSG_V2',
      'POPULARITY_RED_POCKET_V2_START',
      'POPULARITY_RED_POCKET_V2_WINNER_LIST',
      'ANCHOR_LOT_START',
      'ANCHOR_LOT_AWARD',
    ] as const
    const seen = cmds.map(cmd => collect(cmd))
    for (const cmd of cmds) {
      json.parse(JSON.stringify({ cmd, data: { id: 1 } }))
      json.parse(JSON.stringify({ cmd, data: null }))
    }
    expect(seen.map(msgs => msgs.length)).toEqual([1, 1, 1, 1, 1, 1, 1])
  })

  test('ignores other commands, malformed payloads and plain JSON', () => {
    const consoleError = spyOn(console, 'error')
    try {
      const danmaku = collect('DANMU_MSG')
      const superChats = collect('SUPER_CHAT_MESSAGE')
      json.parse(JSON.stringify({ cmd: 'DANMU_MSG_MIRROR', info: [[], 'mirror', [1, 'a']] }))
      json.parse(JSON.stringify({ cmd: 'DANMU_MSG', info: 'not an array' }))
      json.parse(JSON.stringify({ cmd: 'SUPER_CHAT_MESSAGE', data: { id: '7' } }))
      json.parse(JSON.stringify({ cmd: 'constructor', data: {} }))
      json.parse(JSON.stringify({ info: [[], 'no cmd', [1, 'a']] }))
      json.parse('[{"cmd":"DANMU_MSG"}]')
      expect(danmaku).toEqual([])
      expect(superChats).toEqual([])
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a throwing handler neither breaks the parse nor starves other handlers', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      cleanups.push(
        onLiveMessage('DANMU_MSG', () => {
          throw new Error('handler bug')
        })
      )
      const danmaku = collect('DANMU_MSG')
      const payload = { cmd: 'DANMU_MSG', info: [[], '好耶', [1, 'a']] }
      expect(json.parse(JSON.stringify(payload))).toEqual(payload)
      expect(danmaku).toHaveLength(1)
      expect(consoleError).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('unsubscribing and reinstalling stop extra deliveries', () => {
    installLiveMessageTap(json)
    const danmaku: string[] = []
    const off = onLiveMessage('DANMU_MSG', msg => danmaku.push(msg.info[1]))
    json.parse(JSON.stringify({ cmd: 'DANMU_MSG', info: [[], 'once', [1, 'a']] }))
    off()
    json.parse(JSON.stringify({ cmd: 'DANMU_MSG', info: [[], 'after', [1, 'a']] }))
    expect(danmaku).toEqual(['once'])
  })
})
