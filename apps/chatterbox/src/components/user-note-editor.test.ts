import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { join } from 'node:path'

import type { UserNote } from '../lib/user-notes'

import { bundle, importFresh } from '../testing/bundle'
import { FakeNode } from '../testing/fake-dom'

type Editor = typeof import('./user-note-editor') &
  typeof import('../lib/user-notes') &
  Pick<typeof import('preact'), 'h' | 'options' | 'render'>

const ENTRY = join(import.meta.dir, '__user-note-editor-entry__.ts')

/** The editor, the notes store and Preact as one bundle over the in-memory GM store; imported fresh per test. */
const code = await bundle(
  ENTRY,
  {
    [ENTRY]: [
      "export { UserNoteEditor } from './user-note-editor'",
      "export * from '../lib/user-notes'",
      "export { h, options, render } from 'preact'",
    ].join('\n'),
  },
  [[/^\$$/, join(import.meta.dir, '../testing/fake-gm-transport.ts')]]
)

// Preact's render queue and after-paint effects, run by hand so a test can act between them.
const renders: (() => void)[] = []
const frames: (() => void)[] = []

function drain(queue: (() => void)[]): void {
  for (let next = queue.shift(); next; next = queue.shift()) next()
}

function settle(): void {
  while (renders.length || frames.length) {
    drain(renders)
    drain(frames)
  }
}

const originalWindow = Reflect.get(globalThis, 'window')

beforeEach(() => {
  jest.useFakeTimers()
  Reflect.set(globalThis, 'window', { setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms) })
})

afterEach(() => {
  renders.length = 0
  frames.length = 0
  jest.useRealTimers()
  Reflect.set(globalThis, 'window', originalWindow)
})

async function mountEditor(uid: number, notes: Record<string, UserNote> = {}) {
  const editor = await importFresh<Editor>(code)
  editor.options.debounceRendering = cb => void renders.push(cb)
  editor.options.requestAnimationFrame = cb => void frames.push(cb)
  editor.userNotes.value = notes
  const root = new FakeNode(1, 'div')
  const show = (shownUid: number) => {
    editor.render(editor.h(editor.UserNoteEditor, { uid: shownUid }), root)
    settle()
  }
  show(uid)
  const textarea = root.find('textarea')
  if (!textarea) throw new Error('editor rendered no textarea')
  const type = (value: string) => {
    textarea.value = value
    textarea.dispatchEvent(new Event('input'))
  }
  return { editor, textarea, type, show }
}

test('typing between an autosave and the effects it triggers is kept and saved', async () => {
  const { editor, textarea, type } = await mountEditor(42)
  type('abc')
  jest.advanceTimersByTime(1500)
  expect(editor.getUserNote(42)?.note).toBe('abc')

  // The save re-renders in a microtask; its effects wait for the next frame, and a keystroke can land in between.
  drain(renders)
  type('abcd')
  settle()
  expect(textarea.value).toBe('abcd')

  jest.advanceTimersByTime(1500)
  expect(editor.getUserNote(42)?.note).toBe('abcd')
})

test('an import still refreshes an open editor', async () => {
  const { editor, textarea } = await mountEditor(42, { 42: { note: '旧备注', updatedAt: 1 } })
  expect(textarea.value).toBe('旧备注')

  const file = editor.parseUserNotesFile(
    JSON.stringify({ version: 1, notes: { 42: { note: '新备注', updatedAt: 2 } } })
  )
  editor.applyUserNotesFile(file, 'merge')
  settle()
  expect(textarea.value).toBe('新备注')
})

test('switching uid saves the draft under the old uid and loads the new one', async () => {
  const { editor, textarea, type, show } = await mountEditor(1, { 2: { note: '二号', updatedAt: 1 } })
  type('一号')
  show(2)
  expect(editor.getUserNote(1)?.note).toBe('一号')
  expect(textarea.value).toBe('二号')
})
