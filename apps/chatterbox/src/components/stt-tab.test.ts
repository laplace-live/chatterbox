import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'

import type { SttEngineEventHandler } from '../lib/stt/types'

import { bundle, importFresh } from '../testing/bundle'
import { findVNodes } from '../testing/vnodes'

interface Harness {
  SttTab: typeof import('./stt-tab').SttTab
  store: typeof import('../lib/store')
  render: (component: () => unknown) => unknown
  refs: { current: unknown }[]
  sessions: { onEvent: SttEngineEventHandler }[]
}

// One mounted instance: hook slots persist across `render` calls; effects never run.
const HOOKS = `
  const slots = []
  let index = 0
  export const refs = []
  export function render(component) {
    index = 0
    return component()
  }
  export function useMemo(create) {
    const slot = index++
    if (!(slot in slots)) slots[slot] = create()
    return slots[slot]
  }
  export function useRef(initial) {
    return useMemo(() => {
      const ref = { current: initial }
      refs.push(ref)
      return ref
    })
  }
  export function useState(initial) {
    return useMemo(() => [typeof initial === 'function' ? initial() : initial, () => {}])
  }
  export function useEffect() {}
  export function useLayoutEffect() {}
  export function useContext() {}
`

const ENGINE = `
  export const sessions = []
  export function createSonioxEngine(_params, onEvent) {
    const session = { onEvent, start() {}, async stop() {}, cancel() {} }
    sessions.push(session)
    return session
  }
`

const WORKER = 'export default class {}'

const entry = join(import.meta.dir, '__stt-tab-test-entry__.ts')
const hooks = join(import.meta.dir, '__stt-tab-test-hooks__.ts')
const engine = join(import.meta.dir, '__stt-tab-test-engine__.ts')
const worker = join(import.meta.dir, '__stt-tab-test-worker__.ts')
const code = await bundle(
  entry,
  {
    [entry]: `
      export { SttTab } from './stt-tab'
      export * as store from '../lib/store'
      export { render, refs } from ${JSON.stringify(hooks)}
      export { sessions } from ${JSON.stringify(engine)}
    `,
    [hooks]: HOOKS,
    [engine]: ENGINE,
    [worker]: WORKER,
  },
  [
    [/^\$$/, join(import.meta.dir, '../testing/fake-gm-transport.ts')],
    [/^preact\/hooks$/, hooks],
    [/\/soniox-engine$/, engine],
    [/\?worker&inline$/, worker],
  ]
)

const hadLocation = 'location' in globalThis
const realLocation: unknown = Reflect.get(globalThis, 'location')
let h: Harness

beforeAll(async () => {
  // Off B站, so wbi.ts leaves XMLHttpRequest alone at import.
  Reflect.set(globalThis, 'location', new URL('https://test.invalid/'))
  h = await importFresh<Harness>(code)
})

afterAll(() => {
  if (hadLocation) Reflect.set(globalThis, 'location', realLocation)
  else Reflect.deleteProperty(globalThis, 'location')
})

test('a long session keeps the transcript box tail without holding the whole transcript', () => {
  h.store.sonioxApiKey.value = 'key'
  h.store.sonioxTranslationEnabled.value = false
  h.store.sttAutoSend.value = false
  const toggle = findVNodes(h.render(h.SttTab), ({ props }) => props.children === '开始转录')[0]?.props.onClick
  if (typeof toggle !== 'function') throw new Error('start button not rendered')
  toggle()
  const [session] = h.sessions
  session.onEvent({ type: 'connected' })

  const finals = [
    'a'.repeat(499),
    'b',
    'c',
    '主播晚上好😀'.repeat(150),
    ...Array.from({ length: 300 }, (_, i) => `第${i}句话。`),
    'x'.repeat(50_000),
    '最后一句。',
  ]
  let transcript = ''
  for (const text of finals) {
    session.onEvent({ type: 'transcript', chunks: [{ text, isFinal: true, kind: 'original' }] })
    transcript += text
    const box = findVNodes(h.render(h.SttTab), ({ props }) => props.title === '转录结果：')[0]?.props
    expect(box?.final).toBe(transcript.length > 500 ? `…${transcript.slice(-500)}` : transcript)
  }

  const held = h.refs.flatMap(ref => (typeof ref.current === 'string' ? [ref.current.length] : []))
  expect(Math.max(...held)).toBeLessThanOrEqual(501)
})

test('finals feed the AI 融入 transcript buffer only while AI 融入 is on', () => {
  h.store.sonioxApiKey.value = 'key'
  h.store.sttAutoSend.value = false
  h.store.sttTranscriptBuffer.value = ''
  // The tab instance persists across tests, so reuse a running session or start one.
  const start = findVNodes(h.render(h.SttTab), ({ props }) => props.children === '开始转录')[0]?.props.onClick
  if (typeof start === 'function') {
    start()
    h.sessions.at(-1)?.onEvent({ type: 'connected' })
  }
  const session = h.sessions.at(-1)
  if (!session) throw new Error('no session started')
  const final = (text: string) =>
    session.onEvent({ type: 'transcript', chunks: [{ text, isFinal: true, kind: 'original' }] })

  h.store.aiChatEnabled.value = false
  final('关着的时候说的话。')
  expect(h.store.sttTranscriptBuffer.value).toBe('')

  h.store.aiChatEnabled.value = true
  final('开着的时候说的话。')
  expect(h.store.sttTranscriptBuffer.value).toBe('开着的时候说的话。')
})
