import { describe, expect, test } from 'bun:test'

import { storedLiveEvent } from '../testing/stored-live-event'
import { orderRows, toRows } from './live-event-rows'

/** One hit of a 小花花 combo, keyed as LAPLACE Chat does. */
function hit(ts: number, combo: string, total: number, fields: object = {}) {
  return storedLiveEvent({
    type: 'gift',
    id: `${ts}:1001:${combo}:31036:${total}`,
    giftAmount: 1,
    price: 100,
    priceNormalized: 0.1,
    timestampNormalized: ts * 1000,
    ...fields,
  })
}

describe('toRows', () => {
  test('folds a combo’s hits into its newest, summing amount and price', () => {
    const sc = storedLiveEvent({ type: 'superchat', id: 'sc', timestampNormalized: 3500 })
    const rows = toRows([hit(4, 'a', 0.3), sc, hit(3, 'a', 0.2), hit(2, 'b', 0.1), hit(1, 'a', 0.1)])
    expect(rows.map(row => row.ids)).toEqual([
      ['4:1001:a:31036:0.3', '3:1001:a:31036:0.2', '1:1001:a:31036:0.1'],
      ['sc'],
      ['2:1001:b:31036:0.1'],
    ])
    expect(rows[0].event).toMatchObject({ id: '4:1001:a:31036:0.3', giftAmount: 3, price: 300 })
    expect(rows[0].event.type === 'gift' && rows[0].event.priceNormalized).toBeCloseTo(0.3)
  })

  test('a combo is read once every hit is', () => {
    expect(toRows([hit(2, 'a', 0.2), hit(1, 'a', 0.1, { read: true })])[0].event.read).toBe(false)
    expect(toRows([hit(2, 'a', 0.2, { read: true }), hit(1, 'a', 0.1, { read: true })])[0].event.read).toBe(true)
  })
})

describe('orderRows', () => {
  test('desc keeps newest first and asc reverses rows without splitting combos or mutating input', () => {
    const sc = storedLiveEvent({ type: 'superchat', id: 'sc', timestampNormalized: 3500 })
    const rows = toRows([hit(4, 'a', 0.3), sc, hit(3, 'a', 0.2), hit(2, 'b', 0.1), hit(1, 'a', 0.1)])
    const originalIds = rows.map(row => row.event.id)

    const desc = orderRows(rows, 'desc')
    expect(desc.map(row => row.event.id)).toEqual(originalIds)

    const asc = orderRows(rows, 'asc')
    expect(asc.map(row => row.event.id)).toEqual(['2:1001:b:31036:0.1', 'sc', '4:1001:a:31036:0.3'])
    expect(asc[2].ids).toEqual(['4:1001:a:31036:0.3', '3:1001:a:31036:0.2', '1:1001:a:31036:0.1'])
    expect(asc[2].event).toMatchObject({
      id: '4:1001:a:31036:0.3',
      timestampNormalized: 4000,
      giftAmount: 3,
      price: 300,
    })
    expect(asc[2].event.type === 'gift' && asc[2].event.priceNormalized).toBeCloseTo(0.3)

    expect(desc).not.toBe(rows)
    expect(asc).not.toBe(rows)
    expect(rows.map(row => row.event.id)).toEqual(originalIds)
  })
})
