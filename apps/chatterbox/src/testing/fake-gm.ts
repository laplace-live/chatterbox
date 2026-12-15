import { join } from 'node:path'

import type { FakeGmRequest } from './fake-gm-transport'

import { bundle, importFresh } from './bundle'

const ENTRY = join(import.meta.dir, '__fake-gm-entry__.ts')
const TRANSPORT = join(import.meta.dir, 'fake-gm-transport.ts')
const SEED_PLACEHOLDER = '__FAKE_GM_SEED_KEY__'
const bundles = new Map<string, Promise<string>>()
let loads = 0

/** Bundle a fresh copy of `module` with `$` swapped for the fake transport (`requests`) and storage (`store`). */
export async function loadWithFakeGm<T>(
  module: URL,
  seed: Iterable<readonly [string, unknown]> = []
): Promise<T & { requests: FakeGmRequest[]; store: Map<string, unknown> }> {
  const path = Bun.fileURLToPath(module)
  const entry = `export * from ${JSON.stringify(path)}\nexport { requests, store } from '$'`
  const cached = bundles.get(path) ?? bundle(ENTRY, { [ENTRY]: entry }, [[/^\$$/, TRANSPORT]])
  bundles.set(path, cached)
  const seedKey = `__fakeGmSeed_${++loads}`
  Reflect.set(globalThis, seedKey, new Map<string, unknown>(seed))
  try {
    return await importFresh((await cached).replaceAll(SEED_PLACEHOLDER, seedKey))
  } finally {
    Reflect.deleteProperty(globalThis, seedKey)
  }
}
