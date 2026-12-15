import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { bundle, importFresh } from '../../testing/bundle'

const ENTRY = join(import.meta.dir, '__alert-dialog-entry__.ts')
const code = await bundle(ENTRY, { [ENTRY]: "export * from './alert-dialog'" })

/** The promise's value, or `'pending'` if it hasn't settled by the next macrotask. */
function settled<T>(promise: Promise<T>): Promise<T | 'pending'> {
  return Promise.race([promise, Bun.sleep(0).then((): 'pending' => 'pending')])
}

test('a newer confirm cancels the one still open and stays open itself', async () => {
  const { showConfirm } = await importFresh<typeof import('./alert-dialog')>(code)
  const resend = showConfirm({ title: '这条醒目留言已经发送过，要再发一次吗？', confirmText: '再发一次' })
  const send = showConfirm({ title: '确认发送以下弹幕？', body: '好耶', confirmText: '发送' })
  expect(await settled(resend)).toBe(false)
  expect(await settled(send)).toBe('pending')
})
