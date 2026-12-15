/** Per-uid local user notes under one GM key; the notes-only export shares them without leaking other settings. */

import { fileTimestamp } from './display-time'
import { gmSignal } from './gm-signal'
import { downloadJson, errorMessage, isRecord } from './utils'

export interface UserNote {
  /** Free-form note text. May contain newlines. No length limit. */
  note: string
  /** Unix ms timestamp of the last edit. Drives merge-import precedence. */
  updatedAt: number
}

/** UID-keyed note map. Keyed by `String(uid)` so JSON round-trips don't mutate keys. */
export const userNotes = gmSignal<Record<string, UserNote>>('userNotes', {})

/** Read the note for `uid`. Returns null when the uid has no note. */
export function getUserNote(uid: number | null): UserNote | null {
  if (uid === null) return null
  const notes = userNotes.value
  const key = String(uid)
  // `hasOwn` so a uid like `toString`/`__proto__` can't return a prototype method.
  return Object.hasOwn(notes, key) ? (notes[key] ?? null) : null
}

/** Upsert the note for `uid`; a blank `note` deletes the entry instead, so the indicator stays accurate. */
export function setUserNote(uid: number, note: string): void {
  if (!note.trim()) {
    deleteUserNote(uid)
    return
  }
  // New object identity so `useEffect`/`computed` consumers fire; mutating in place wouldn't.
  userNotes.value = { ...userNotes.value, [String(uid)]: { note, updatedAt: Date.now() } }
}

/** Remove the note for `uid`. No-op when the uid has no note. */
export function deleteUserNote(uid: number): void {
  const key = String(uid)
  if (!Object.hasOwn(userNotes.value, key)) return
  const { [key]: _removed, ...rest } = userNotes.value
  userNotes.value = rest
}

/** Notes-only export file format. Bumped only on breaking shape changes. */
const FILE_VERSION = 1
const FILE_PREFIX = 'laplace-chatterbox-user-notes'
/** `String(uid)` keys only; names like `__proto__` or `toString` collide with `Object.prototype`. */
const UID_KEY = /^\d+$/

/** A parsed notes file: its export time (`''` when absent) and the notes to apply. */
export interface UserNotesFile {
  exportedAt: string
  notes: Record<string, UserNote>
}

/**
 * Trigger a browser download of the current notes as JSON; returns the count written.
 * Empty is fine (emits `notes: {}`), so a successful return means the file downloaded.
 */
export function exportUserNotes(): number {
  const notes = userNotes.value
  downloadJson(`${FILE_PREFIX}-${fileTimestamp()}.json`, {
    version: FILE_VERSION,
    exportedAt: new Date().toISOString(),
    notes,
  })
  return Object.keys(notes).length
}

/**
 * Parse `text` as a `UserNotesFile`; throws a user-facing message if malformed.
 * Wrong-shape entries are dropped individually rather than rejecting the whole file.
 */
export function parseUserNotesFile(text: string): UserNotesFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`JSON 解析失败：${errorMessage(err)}`)
  }
  if (!isRecord(parsed)) {
    throw new Error('备注文件格式无效')
  }
  const rawNotes = parsed.notes
  if (!isRecord(rawNotes) || Array.isArray(rawNotes)) {
    throw new Error('备注文件缺少 notes 字段')
  }
  const notes: Record<string, UserNote> = {}
  for (const [key, v] of Object.entries(rawNotes)) {
    if (!UID_KEY.test(key)) continue
    // Skip blank entries: they'd show an indicator but reveal an empty editor.
    if (!isRecord(v) || typeof v.note !== 'string' || !v.note.trim()) continue
    const updatedAt = typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now()
    notes[key] = { note: v.note, updatedAt }
  }
  return { exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '', notes }
}

export type UserNotesImportMode = 'merge' | 'replace'

export interface UserNotesImportResult {
  /** Notes added (uid wasn't present before). */
  added: number
  /** Notes overwritten (uid was present and the incoming entry won). */
  updated: number
  /** Notes the incoming file had but were SKIPPED because the local copy was newer. */
  skipped: number
  /** Notes removed from the local store (only in `replace` mode). */
  removed: number
}

/**
 * Apply a parsed notes file to local storage.
 * - `replace`: drop all existing notes and load the file's; `skipped` is always 0.
 * - `merge`: per-uid newest-`updatedAt` wins; local-only entries are preserved.
 */
export function applyUserNotesFile(file: UserNotesFile, mode: UserNotesImportMode): UserNotesImportResult {
  const result: UserNotesImportResult = { added: 0, updated: 0, skipped: 0, removed: 0 }

  if (mode === 'replace') {
    result.removed = Object.keys(userNotes.value).length
    result.added = Object.keys(file.notes).length
    // Clone for fresh object identity so `useEffect` deps fire.
    userNotes.value = { ...file.notes }
    return result
  }

  const next = { ...userNotes.value }
  for (const [uid, incoming] of Object.entries(file.notes)) {
    const existing = Object.hasOwn(next, uid) ? next[uid] : undefined
    if (!existing) {
      next[uid] = incoming
      result.added++
    } else if (incoming.updatedAt > existing.updatedAt) {
      next[uid] = incoming
      result.updated++
    } else {
      result.skipped++
    }
  }
  userNotes.value = next
  return result
}
