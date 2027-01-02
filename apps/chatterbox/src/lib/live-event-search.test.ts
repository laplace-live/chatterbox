import { describe, expect, test } from 'bun:test'

import type { StoredLiveEvent } from './live-event-db'

import { storedLiveEvent } from '../testing/stored-live-event'
import { compileLiveEventSearch } from './live-event-search'

const sc = storedLiveEvent({
  type: 'superchat',
  uid: 7,
  username: 'Alice',
  message: '主播加油',
  priceNormalized: 30,
  medal: { name: '小猫' },
})
const gift = storedLiveEvent({
  type: 'gift',
  uid: 8,
  username: '鲍勃',
  message: '小花花',
  priceNormalized: 1,
  medal: { name: '' },
})
const toast = storedLiveEvent({ type: 'toast', uid: 9, username: '卡萝', message: '开通了舰长', priceNormalized: 198 })
const lottery = storedLiveEvent({ type: 'lottery-start', uid: 0, username: '', message: '天选：周边' })
const all = [sc, gift, toast, lottery]

function search(query: string, events = all): StoredLiveEvent[] {
  const match = compileLiveEventSearch(query)
  return match ? events.filter(match) : events
}

describe('compileLiveEventSearch', () => {
  test('a blank query filters nothing', () => {
    expect(compileLiveEventSearch('  ')).toBeNull()
  })

  test('words match name, message and medal, case-insensitively; a dash excludes', () => {
    expect(search('alice')).toEqual([sc])
    expect(search('小猫')).toEqual([sc])
    expect(search('加油 alice')).toEqual([sc])
    expect(search('-小花花')).toEqual([sc, toast, lottery])
  })

  test('a keyword’s values OR together; keywords AND', () => {
    expect(search('type:sc,guard')).toEqual([sc, toast])
    expect(search('-type:gift -type:superchat')).toEqual([toast, lottery])
    expect(search('type:lottery')).toEqual([lottery])
    expect(search('uid:8,9 type:gift')).toEqual([gift])
    expect(search('username:鲍')).toEqual([gift])
  })

  test('a uid matches whole, masked viewers’ negative ones too; a bare number still matches part of one', () => {
    const longer = storedLiveEvent({ type: 'gift', uid: 1078 })
    const masked = storedLiveEvent({ type: 'gift', uid: -7 })
    const events = [sc, longer, masked]
    expect(search('uid:7', events)).toEqual([sc])
    expect(search('uid:-7', events)).toEqual([masked])
    expect(search('-uid:7', events)).toEqual([longer, masked])
    expect(search('07', events)).toEqual([longer])
  })

  test('a uid also finds the draws that user won', () => {
    const redEnvelope = storedLiveEvent({
      type: 'red-envelope-result',
      uid: 0,
      list: [
        [1, '甲'],
        [77, '乙'],
      ],
    })
    const drawn = storedLiveEvent({ type: 'lottery-result', uid: 0, list: [{ uid: 77, uname: '乙', face: '' }] })
    const events = [sc, redEnvelope, drawn]
    expect(search('uid:77', events)).toEqual([redEnvelope, drawn])
    expect(search('uid:1', events)).toEqual([redEnvelope])
    expect(search('uid:7', events)).toEqual([sc])
    expect(search('-uid:77', events)).toEqual([sc])
  })

  test('price compares numbers, skipping kinds without one', () => {
    expect(search('price:>=30')).toEqual([sc, toast])
    expect(search('price:1..30')).toEqual([sc, gift])
    expect(search('-price:<100')).toEqual([toast, lottery])
    // Half-typed: no filter rather than nothing.
    expect(search('price:>')).toEqual(all)
  })

  test('a field without a value yet is no filter', () => {
    expect(search('uid:')).toEqual(all)
    expect(search('-type:')).toEqual(all)
    expect(search('type:sc,')).toEqual([sc])
  })

  test('unknown keywords are ignored', () => {
    expect(search('foo:bar')).toEqual(all)
  })
})
