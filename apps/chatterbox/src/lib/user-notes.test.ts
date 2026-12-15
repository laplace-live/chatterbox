import { expect, test } from 'bun:test'

import { loadWithFakeGm } from '../testing/fake-gm'

const loadUserNotes = () => loadWithFakeGm<typeof import('./user-notes')>(new URL('./user-notes.ts', import.meta.url))

// Raw JSON: an object literal can't carry an own `__proto__` key, but a hand-edited or hostile notes file can.
const FILE_WITH_NON_UID_KEYS = `{
  "version": 1,
  "exportedAt": "2026-12-01T00:00:00.000Z",
  "notes": {
    "__proto__": { "note": "原型", "updatedAt": 5 },
    "toString": { "note": "继承名", "updatedAt": 5 },
    "42": { "note": "主播", "updatedAt": 5 }
  }
}`

test('a notes file keeps only uid keys and leaves the parsed map a plain object', async () => {
  const { parseUserNotesFile } = await loadUserNotes()
  const file = parseUserNotesFile(FILE_WITH_NON_UID_KEYS)
  expect(Object.keys(file.notes)).toEqual(['42'])
  expect(Object.getPrototypeOf(file.notes)).toBe(Object.prototype)
})

test('a merge import adds new uids instead of counting non-uid names as already present', async () => {
  const { applyUserNotesFile, parseUserNotesFile, userNotes } = await loadUserNotes()
  userNotes.value = { 7: { note: '本地', updatedAt: 9 } }
  const result = applyUserNotesFile(parseUserNotesFile(FILE_WITH_NON_UID_KEYS), 'merge')
  expect(result).toEqual({ added: 1, updated: 0, skipped: 0, removed: 0 })
  expect(userNotes.value).toEqual({ 7: { note: '本地', updatedAt: 9 }, 42: { note: '主播', updatedAt: 5 } })
})

test('a replace import stores only the uid notes', async () => {
  const { applyUserNotesFile, parseUserNotesFile, userNotes } = await loadUserNotes()
  userNotes.value = { 7: { note: '本地', updatedAt: 9 } }
  const result = applyUserNotesFile(parseUserNotesFile(FILE_WITH_NON_UID_KEYS), 'replace')
  expect(result).toEqual({ added: 1, updated: 0, skipped: 0, removed: 1 })
  expect(userNotes.value).toEqual({ 42: { note: '主播', updatedAt: 5 } })
})
