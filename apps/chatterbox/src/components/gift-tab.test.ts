import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { join } from 'node:path'

import { bundle, importFresh } from '../testing/bundle'
import { storedLiveEvent } from '../testing/stored-live-event'
import { findVNodes, type VNodeLike } from '../testing/vnodes'

interface Harness {
  GiftTab: typeof import('./gift-tab').GiftTab
  live: typeof import('../lib/live-events')
  store: typeof import('../lib/store')
  render: (component: () => unknown) => unknown
  runEffects: () => void
}

// One mounted instance: hook slots persist across `render` calls, and effects run by hand.
const HOOKS = `
  const slots = []
  let index = 0
  let effects = []
  export function render(component) {
    index = 0
    effects = []
    return component()
  }
  export function runEffects() {
    for (const effect of effects) {
      if (effect.cleanup) effect.cleanup()
      effect.cleanup = effect.run()
    }
  }
  export function useMemo(create) {
    const slot = index++
    if (!(slot in slots)) slots[slot] = create()
    return slots[slot]
  }
  export function useRef(initial) {
    return useMemo(() => ({ current: initial }))
  }
  export function useState(initial) {
    return useMemo(() => [typeof initial === 'function' ? initial() : initial, () => {}])
  }
  export function useEffect(run, deps) {
    const effect = useMemo(() => ({}))
    if (effect.deps && deps.every((dep, i) => dep === effect.deps[i])) return
    effect.deps = deps
    effect.run = run
    effects.push(effect)
  }
  export function useLayoutEffect() { index++ }
  export function useContext() {}
`

const entry = join(import.meta.dir, '__gift-tab-test-entry__.ts')
const hooks = join(import.meta.dir, '__gift-tab-test-hooks__.ts')
const viewportList = join(import.meta.dir, '__gift-tab-test-viewport-list__.ts')
const code = await bundle(
  entry,
  {
    [entry]: `
      export { GiftTab } from './gift-tab'
      export * as live from '../lib/live-events'
      export * as store from '../lib/store'
      export { render, runEffects } from ${JSON.stringify(hooks)}
    `,
    [hooks]: HOOKS,
    [viewportList]: 'export function ViewportList() {}',
  },
  [
    [/^\$$/, join(import.meta.dir, '../testing/fake-gm-transport.ts')],
    [/^preact\/hooks$/, hooks],
    [/\/viewport-list$/, viewportList],
  ]
)

const real = { location: Reflect.get(globalThis, 'location'), window: Reflect.get(globalThis, 'window') }
let page: EventTarget

beforeEach(() => {
  jest.useFakeTimers()
  page = new EventTarget()
  // Off B站, so wbi.ts leaves XMLHttpRequest alone at import.
  Reflect.set(globalThis, 'location', new URL('https://test.invalid/'))
  Reflect.set(globalThis, 'window', page)
})

afterEach(() => {
  jest.useRealTimers()
  for (const [name, value] of Object.entries(real)) Reflect.set(globalThis, name, value)
})

const first = storedLiveEvent({ id: 'first', type: 'superchat', scId: 1, priceNormalized: 30 })
const second = storedLiveEvent({ id: 'second', type: 'superchat', scId: 2, priceNormalized: 30 })

/** Render the component element in `tree` whose component is called `name`. */
function renderInto(tree: unknown, name: string): unknown {
  const [node] = findVNodes(tree, ({ type }) => typeof type === 'function' && type.name === name)
  if (typeof node?.type !== 'function') throw new Error(`no ${name}`)
  return node.type(node.props)
}

function handlerOf(node: VNodeLike | undefined, name: string): (e?: unknown) => void {
  const handler = node?.props[name]
  if (typeof handler !== 'function') throw new Error(`no ${name}`)
  return e => void handler(e)
}

/** The tab listing {@link first}, with its sender's menu open. */
async function openMenu() {
  const h = await importFresh<Harness>(code)
  h.store.dialogOpen.value = true
  h.store.activeTab.value = 'gift'
  h.live.liveEventsLoaded.value = true
  h.live.liveEvents.value = [first]

  const tab = () => {
    const tree = h.render(h.GiftTab)
    const [list] = findVNodes(tree, ({ type }) => typeof type === 'function' && type.name === 'ViewportList')
    return { tree, list }
  }
  const { list } = tab()
  const row = list?.props.children
  if (typeof row !== 'function') throw new Error('no list')
  const sender = renderInto(renderInto(row({ event: first, ids: [first.id] }), 'SuperChatRow'), 'Sender')
  const [name] = findVNodes(renderInto(sender, 'UserName'), ({ type }) => type === 'button')
  handlerOf(name, 'onClick')({ currentTarget: {} })
  const { tree } = tab()
  h.runEffects()

  const [menu] = findVNodes(renderInto(tree, 'RowPopovers'), ({ props }) => props.onFilter !== undefined)
  return {
    live: h.live,
    close: handlerOf(menu, 'onClose'),
    /** The list's rows by id, and its key. */
    listed: () => {
      const { list } = tab()
      const items = list?.props.items
      return { ids: Array.isArray(items) ? items.map(({ event }) => event.id) : [], key: list?.key }
    },
  }
}

test('an open user menu holds the rows, and their key when another tab makes this one re-read them', async () => {
  const { live, close, listed } = await openMenu()
  const held = listed()
  expect(held.ids).toEqual(['first'])

  live.liveEvents.value = [second, first]
  live.liveEventListVersion.value++
  expect(listed()).toEqual(held)

  close()
  const { ids, key } = listed()
  expect(ids).toEqual(['second', 'first'])
  expect(key).not.toBe(held.key)
})

test('the press that closes a user menu holds the rows until it has clicked', async () => {
  const { live, close, listed } = await openMenu()
  live.liveEvents.value = [second, first]
  page.dispatchEvent(new Event('mousedown'))
  close()
  expect(listed().ids).toEqual(['first'])
  page.dispatchEvent(new Event('mouseup'))
  // Its click comes next, before any timer.
  expect(listed().ids).toEqual(['first'])
  jest.advanceTimersByTime(1)
  expect(listed().ids).toEqual(['second', 'first'])
})

test('a press whose mouseup never comes stops holding the rows after a second', async () => {
  const { live, close, listed } = await openMenu()
  live.liveEvents.value = [second, first]
  page.dispatchEvent(new Event('mousedown'))
  close()
  jest.advanceTimersByTime(999)
  expect(listed().ids).toEqual(['first'])
  jest.advanceTimersByTime(2)
  expect(listed().ids).toEqual(['second', 'first'])
})

test('a paused 礼物 tab says so, and its button resumes recording', async () => {
  const h = await importFresh<Harness>(code)
  const notice = () =>
    findVNodes(h.render(h.GiftTab), ({ type }) => typeof type === 'function' && type.name === 'PausedNotice')
  expect(notice()).toEqual([])

  h.store.liveEventRecordingEnabled.value = false
  const [button] = findVNodes(renderInto(notice(), 'PausedNotice'), ({ props }) => props.onClick !== undefined)
  handlerOf(button, 'onClick')()
  expect(h.store.liveEventRecordingEnabled.value).toBe(true)
  expect(notice()).toEqual([])
})
