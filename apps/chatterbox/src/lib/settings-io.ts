import { GM_deleteValue, GM_getValue, GM_listValues, GM_setValue } from '$'
import { fileTimestamp } from './display-time'
import { RELAY_KEY_PREFIX } from './laplace-chat/relay-state'
import { downloadJson, errorMessage, isRecord } from './utils'
import { VERSION } from './version'

/** Export file format version; bump only on non-backwards-compatible changes. */
const FILE_VERSION = 1

/** A parsed settings file: its export time (`''` when absent) and the GM key → value map to restore. */
interface SettingsFile {
  exportedAt: string
  data: Record<string, unknown>
}

/** Settings keys, minus the transient LAPLACE Chat relay state that must never land in (or be cleared by) a backup. */
function settingsKeys(): string[] {
  return GM_listValues().filter(key => !key.startsWith(RELAY_KEY_PREFIX))
}

/** Snapshot all GM storage keys to a downloaded JSON file; returns keys written. */
export function exportSettings(): number {
  const keys = settingsKeys()
  // Own properties, so a `__proto__` key is written instead of setting the prototype.
  const data: Record<string, unknown> = Object.fromEntries(keys.map(key => [key, GM_getValue(key)]))
  // `scriptVersion` is informational only.
  downloadJson(`laplace-chatterbox-settings-${fileTimestamp()}.json`, {
    version: FILE_VERSION,
    scriptVersion: VERSION,
    exportedAt: new Date().toISOString(),
    data,
  })
  return keys.length
}

/** Parse `text` into a SettingsFile; throws a user-facing message if malformed. */
export function parseSettingsFile(text: string): SettingsFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`JSON 解析失败：${errorMessage(err)}`)
  }
  if (!isRecord(parsed)) {
    throw new Error('设置文件格式无效')
  }
  const data = parsed.data
  if (!isRecord(data) || Array.isArray(data)) {
    throw new Error('设置文件缺少 data 字段')
  }
  return { exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '', data }
}

/**
 * Full restore of GM storage from `file`: keys absent from `file.data` are deleted, not merged.
 * Signals aren't updated in place — callers must reload so they re-init from the new GM values.
 */
export function applySettingsFile(file: SettingsFile): void {
  for (const key of settingsKeys()) {
    if (!Object.hasOwn(file.data, key)) GM_deleteValue(key)
  }
  for (const [key, value] of Object.entries(file.data)) {
    if (!key.startsWith(RELAY_KEY_PREFIX)) GM_setValue(key, value)
  }
}
