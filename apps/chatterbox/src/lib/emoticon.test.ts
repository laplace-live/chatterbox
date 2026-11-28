import { describe, expect, test } from 'bun:test'

import type { BilibiliEmoticonPackage } from '../types'

import { loadWithFakeGm } from '../testing/fake-gm'

const emoticon = await loadWithFakeGm<typeof import('./emoticon')>(new URL('./emoticon.ts', import.meta.url))

const packages: BilibiliEmoticonPackage[] = [
  {
    pkg_id: 1,
    pkg_name: '房间专属表情',
    pkg_type: 2,
    pkg_descript: '',
    emoticons: [
      { emoji: '应援', descript: '', url: '', emoticon_unique: 'room_42_8', emoticon_id: 8, perm: 1 },
      { emoji: '舰长', descript: '', url: '', emoticon_unique: 'room_42_9', emoticon_id: 9, perm: 0 },
    ],
  },
]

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
