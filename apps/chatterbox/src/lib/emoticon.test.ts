import { beforeEach, describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import type { BilibiliEmoticonPackage } from '../types'

import { loadWithMocks } from '../testing/load-with-mocks'

const cachedEmoticonPackages = signal<BilibiliEmoticonPackage[]>([])
const emoticon = await loadWithMocks<typeof import('./emoticon')>(new URL('./emoticon.ts', import.meta.url), {
  './store': { cachedEmoticonPackages },
})

const packages: BilibiliEmoticonPackage[] = [
  {
    pkg_id: 1,
    pkg_name: '房间专属表情',
    pkg_type: 2,
    pkg_descript: '',
    emoticons: [
      { emoji: '应援', descript: '', url: '', emoticon_unique: 'room_42_8', emoticon_id: 8, perm: 1 },
      { emoji: '舰长', descript: '', url: '', emoticon_unique: 'room_42_9', emoticon_id: 9, perm: 0 },
      {
        emoji: '提督',
        descript: '',
        url: '',
        emoticon_unique: 'room_42_10',
        emoticon_id: 10,
        perm: 0,
        unlock_show_text: '提督',
      },
    ],
  },
]

beforeEach(() => {
  cachedEmoticonPackages.value = packages
})

describe('emoticonSendBlock', () => {
  test('an emote in this account’s room packages is sendable', () => {
    expect(emoticon.emoticonSendBlock('room_42_8', packages)).toBeNull()
  })

  test('a locked emote is blocked', () => {
    expect(emoticon.emoticonSendBlock('room_42_9', packages)).toBe('locked')
  })

  test('another room’s or an unowned 充电 emote is unavailable', () => {
    expect(emoticon.emoticonSendBlock('room_7_1', packages)).toBe('unavailable')
    expect(emoticon.emoticonSendBlock('upower_[阿库娅_才女才女]', packages)).toBe('unavailable')
  })

  test('nothing is sendable before the emote list loads', () => {
    expect(emoticon.emoticonSendBlock('room_42_8', [])).toBe('loading')
  })
})

describe('looksLikeEmoticonUnique', () => {
  test('room, official and 充电 IDs', () => {
    expect(emoticon.looksLikeEmoticonUnique('room_22637261_112959')).toBe(true)
    expect(emoticon.looksLikeEmoticonUnique('official_147')).toBe(true)
    expect(emoticon.looksLikeEmoticonUnique('upower_[阿库娅_才女才女]')).toBe(true)
  })

  test('chat text', () => {
    expect(emoticon.looksLikeEmoticonUnique('好耶')).toBe(false)
    expect(emoticon.looksLikeEmoticonUnique('[花]')).toBe(false)
    expect(emoticon.looksLikeEmoticonUnique('upower_')).toBe(false)
    expect(emoticon.looksLikeEmoticonUnique('upower_[]')).toBe(false)
  })
})

describe('isEmoteId', () => {
  test('a sendable or locked emote in the cache', () => {
    expect(emoticon.isEmoteId('room_42_8')).toBe(true)
    expect(emoticon.isEmoteId('room_42_9')).toBe(true)
  })

  test('an ID-shaped emote missing from a loaded cache', () => {
    expect(emoticon.isEmoteId('room_7_1')).toBe(true)
    expect(emoticon.isEmoteId('upower_[阿库娅_才女才女]')).toBe(true)
  })

  test('nothing before the emote list loads', () => {
    cachedEmoticonPackages.value = []
    expect(emoticon.isEmoteId('room_42_8')).toBe(false)
    expect(emoticon.isEmoteId('room_7_1')).toBe(false)
  })

  test('chat text', () => {
    expect(emoticon.isEmoteId('好耶')).toBe(false)
  })
})

describe('formatEmoteReject', () => {
  test('a locked emote, with its unlock requirement when B站 gives one', () => {
    expect(emoticon.formatEmoteReject('room_42_9', '独轮车')).toBe(
      '🔒 独轮车：room_42_9 已被平台锁定（权限不足），已阻止发送'
    )
    expect(emoticon.formatEmoteReject('room_42_10', '独轮车')).toBe(
      '🔒 独轮车：room_42_10 已被平台锁定（需要 提督），已阻止发送'
    )
  })

  test('an ID-shaped emote missing from a loaded cache', () => {
    expect(emoticon.formatEmoteReject('room_7_1', '独轮车')).toBe(
      '🚫 独轮车：room_7_1 不在当前房间表情包内，已阻止发送'
    )
  })

  test('nothing before the emote list loads', () => {
    cachedEmoticonPackages.value = []
    expect(emoticon.formatEmoteReject('room_42_9', '独轮车')).toBeNull()
    expect(emoticon.formatEmoteReject('room_7_1', '独轮车')).toBeNull()
  })

  test('a sendable emote or chat text', () => {
    expect(emoticon.formatEmoteReject('room_42_8', '独轮车')).toBeNull()
    expect(emoticon.formatEmoteReject('好耶', '独轮车')).toBeNull()
  })
})
