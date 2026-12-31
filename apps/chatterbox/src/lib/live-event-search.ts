import { Facet, type NumericComparator, parseNumericComparator } from '@laplace.live/facet'

import type { StoredLiveEvent } from './live-event-db'

const FIELDS = ['type', 'uid', 'origin', 'username', 'message', 'medal'] as const
type Field = (typeof FIELDS)[number]

// LAPLACE Chat's shorthands, so `type:sc,guard` works as on its dashboard.
const TYPE_ALIASES = new Map([
  ['sc', 'superchat'],
  ['guard', 'toast'],
])

function isField(keyword: string): keyword is Field {
  return FIELDS.some(field => field === keyword)
}

function fieldsOf(event: StoredLiveEvent): Record<Field, string> {
  return {
    type: event.type,
    uid: String(event.uid),
    origin: String(event.origin),
    username: event.username.toLowerCase(),
    message: event.message.toLowerCase(),
    medal: 'medal' in event ? event.medal.name.toLowerCase() : '',
  }
}

/** Whether `field` holds `value`; a uid names one user, so only a whole one counts (`uid:2` isn't 1234). */
function holds(key: Field, field: string, value: string): boolean {
  return key === 'uid' ? field === value : field.includes(value)
}

/**
 * A filter for LAPLACE Chat's dashboard search syntax; null for a blank query.
 * @example compileLiveEventSearch('猫 -type:gift price:>=30 uid:123,456')
 */
export function compileLiveEventSearch(query: string): ((event: StoredLiveEvent) => boolean) | null {
  if (query.trim() === '') return null
  const facet = Facet.parse(query)
  const prices: { negated: boolean; matches: NumericComparator }[] = []
  // A keyword's values OR together (`type:sc,toast`); different keywords and exclusions AND.
  const wanted = new Map<Field, string[]>()
  const excluded = new Map<Field, string[]>()
  for (const { keyword, value, negated } of facet.getConditionArray()) {
    const key = keyword.toLowerCase()
    if (key === 'price') {
      // `null` while mid-typing (`price:>`), which shouldn't hide everything.
      const matches = parseNumericComparator(value)
      if (matches) prices.push({ negated, matches })
    } else if (isField(key) && value !== '') {
      const lower = value.toLowerCase()
      const values = negated ? excluded : wanted
      values.set(key, [...(values.get(key) ?? []), key === 'type' ? (TYPE_ALIASES.get(lower) ?? lower) : lower])
    }
  }
  const words = facet.getTextSegments().map(({ text, negated }) => ({ text: text.toLowerCase(), negated }))

  return event => {
    const price = 'priceNormalized' in event ? event.priceNormalized : undefined
    if (prices.some(({ negated, matches }) => matches(price) === negated)) return false
    const fields = fieldsOf(event)
    for (const [key, values] of wanted) if (!values.some(value => holds(key, fields[key], value))) return false
    for (const [key, values] of excluded) if (values.some(value => holds(key, fields[key], value))) return false
    if (words.length === 0) return true
    const text = FIELDS.map(field => fields[field]).join(' ')
    return words.every(({ text: word, negated }) => text.includes(word) !== negated)
  }
}
