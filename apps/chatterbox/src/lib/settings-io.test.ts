import { expect, test } from 'bun:test'

import { loadWithMocks } from '../testing/load-with-mocks'
import { RELAY_KEY_PREFIX } from './laplace-chat/relay-state'
import { errorMessage, isRecord } from './utils'

/** Fresh settings-io over an in-memory GM store; `downloads` holds each exported file's text. */
async function loadSettingsIo() {
  const gm = new Map<string, unknown>()
  const downloads: string[] = []
  const io = await loadWithMocks<typeof import('./settings-io')>(new URL('./settings-io.ts', import.meta.url), {
    $: {
      GM_getValue: (key: string, fallback?: unknown) => (gm.has(key) ? gm.get(key) : fallback),
      GM_setValue: (key: string, value: unknown) => gm.set(key, value),
      GM_deleteValue: (key: string) => gm.delete(key),
      GM_listValues: () => [...gm.keys()],
    },
    './display-time': { fileTimestamp: () => '2026-12-15-00-00-00' },
    './laplace-chat/relay-state': { RELAY_KEY_PREFIX },
    // Serialized as `downloadJson` does.
    './utils': {
      downloadJson: (_name: string, payload: unknown) => downloads.push(JSON.stringify(payload, null, 2)),
      errorMessage,
      isRecord,
    },
    './version': { VERSION: '0.0.0-test' },
  })
  return { ...io, gm, downloads }
}

test('an export writes every GM key, including one named __proto__, so the backup restores it', async () => {
  const { applySettingsFile, exportSettings, parseSettingsFile, gm, downloads } = await loadSettingsIo()
  // Raw JSON: an object literal can't carry an own `__proto__` key, but a restored backup can put one in GM storage.
  applySettingsFile(parseSettingsFile('{"version":1,"data":{"__proto__":{"theme":"dark"},"maxLogLines":500}}'))
  expect([...gm.keys()]).toEqual(['__proto__', 'maxLogLines'])

  expect(exportSettings()).toBe(2)
  const exported = parseSettingsFile(downloads[0])
  expect(Object.keys(exported.data)).toEqual(['__proto__', 'maxLogLines'])

  gm.clear()
  applySettingsFile(exported)
  expect([...gm]).toEqual([
    ['__proto__', { theme: 'dark' }],
    ['maxLogLines', 500],
  ])
})
