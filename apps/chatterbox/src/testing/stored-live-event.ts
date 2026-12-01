import { isStoredLiveEvent, type StoredLiveEvent } from '../lib/live-event-db'

/** A stored record with the fields every kind shares filled in; `fields` adds the kind's own, which storage never reads. */
export function storedLiveEvent(fields: object): StoredLiveEvent {
  const value = {
    id: JSON.stringify(fields),
    origin: 1001,
    uid: 42,
    username: '观众',
    message: '',
    timestampNormalized: 0,
    read: false,
    sentAt: null,
    deleted: false,
    ...fields,
  }
  if (!isStoredLiveEvent(value)) throw new Error('not a stored event')
  return value
}

/** A 醒目留言's B站 id, else the record id. */
export const keyOf = (event: StoredLiveEvent) => (event.type === 'superchat' ? event.scId : event.id)
