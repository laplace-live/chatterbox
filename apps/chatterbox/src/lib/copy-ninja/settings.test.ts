import { expect, test } from 'bun:test'

import { loadWithFakeGm } from '../../testing/fake-gm'

/** A fresh settings module over GM storage holding `values`, as a settings import writes them. */
const load = (values: Record<string, unknown>) =>
  loadWithFakeGm<typeof import('./settings')>(new URL('./settings.ts', import.meta.url), Object.entries(values))

test('a null role or source map reads as empty', async () => {
  const settings = await load({ copyNinjaRoles: null, copyNinjaSources: null })
  settings.copyNinjaSelfUid.value = '42'
  expect(settings.copyNinjaClaimedRole.value).toBe('mirror')
  expect(settings.isCopySourceEnabled('loop')).toBe(true)

  settings.setClaimedRole('master')
  settings.setCopySourceEnabled('loop', false)
  expect(settings.copyNinjaClaimedRole.value).toBe('master')
  expect(settings.isCopySourceEnabled('loop')).toBe(false)
})

test('a non-object role or source map is replaced, not merged into, on the next change', async () => {
  const settings = await load({ copyNinjaRoles: 'master', copyNinjaSources: ['manual'] })
  settings.copyNinjaSelfUid.value = '42'
  settings.setClaimedRole('master')
  settings.setCopySourceEnabled('loop', false)
  expect(settings.store.get('copyNinjaRoles')).toEqual({ 42: 'master' })
  expect(settings.store.get('copyNinjaSources')).toEqual({ loop: false })
})
