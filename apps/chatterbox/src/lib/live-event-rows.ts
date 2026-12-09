import type { StoredLiveEvent } from './live-event-db'

type StoredGift = Extract<StoredLiveEvent, { type: 'gift' }>

/** One line of the 礼物 list: an event, or a gift combo's hits folded together. */
export interface LiveEventRow {
  /** The newest record; a combo's carries the summed amount and price, and is read once every hit is. */
  event: StoredLiveEvent
  /** Every record the row stands for, newest first. */
  ids: string[]
}

// LAPLACE Chat keys gifts `ts:room:combo:giftId:comboTotal`, so one combo's hits share the middle.
function comboKey(gift: StoredGift): string {
  return gift.id.split(':').slice(1, 4).join(':')
}

/** Rows for `events`, newest first; B站 sends a message per hit of a gift combo, which folds into one row. */
export function toRows(events: readonly StoredLiveEvent[]): LiveEventRow[] {
  const rows: LiveEventRow[] = []
  const combos = new Map<string, { event: StoredGift; ids: string[] }>()
  for (const event of events) {
    if (event.type !== 'gift') {
      rows.push({ event, ids: [event.id] })
      continue
    }
    const key = comboKey(event)
    const combo = combos.get(key)
    if (!combo) {
      const row = { event, ids: [event.id] }
      combos.set(key, row)
      rows.push(row)
      continue
    }
    combo.ids.push(event.id)
    const price = combo.event.price + event.price
    combo.event = {
      ...combo.event,
      giftAmount: combo.event.giftAmount + event.giftAmount,
      price,
      // From the integer 金瓜子 total, as the parsers derive it; summed floats drift (0.1 × 3 ≠ 0.3).
      priceNormalized: price / 1000,
      read: combo.event.read && event.read,
    }
  }
  return rows
}
