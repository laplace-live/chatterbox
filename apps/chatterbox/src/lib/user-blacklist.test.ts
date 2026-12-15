import { expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import { isEmoteDanmaku } from './danmaku-stream'
import { buildMemeContributeUrl } from './utils'

type ClickListener = (event: { target?: unknown; stopPropagation(): void }) => void

/** Just enough of B站's chat DOM for the menu hijack: class, tag and `[data-*]` selectors, cloning and clicks. */
class FakeElement {
  parentElement: FakeElement | null = null
  readonly children: FakeElement[] = []
  readonly classList: Set<string>
  readonly attributes = new Map<string, string>()
  readonly style: Record<string, string> = {}
  readonly listeners: ClickListener[] = []
  textContent = ''

  constructor(
    readonly localName: string,
    classes: string[] = [],
    readonly dataset: Record<string, string> = {},
    children: FakeElement[] = []
  ) {
    this.classList = new Set(classes)
    for (const child of children) this.appendChild(child)
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null
  }

  matches(selectors: string): boolean {
    return selectors.split(',').some(selector => {
      if (selector.startsWith('.')) return this.classList.has(selector.slice(1))
      if (selector.startsWith('[data-')) return Object.hasOwn(this.dataset, selector.slice(6, -1))
      return this.localName === selector
    })
  }

  closest(selectors: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) if (el.matches(selectors)) return el
    return null
  }

  querySelectorAll(selectors: string): FakeElement[] {
    return this.children.flatMap(child => [
      ...(child.matches(selectors) ? [child] : []),
      ...child.querySelectorAll(selectors),
    ])
  }

  querySelector(selectors: string): FakeElement | null {
    return this.querySelectorAll(selectors)[0] ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    child.remove()
    this.children.push(child)
    child.parentElement = this
    return child
  }

  remove(): void {
    const siblings = this.parentElement?.children
    siblings?.splice(siblings.indexOf(this), 1)
    this.parentElement = null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(_type: string, listener: ClickListener): void {
    this.listeners.push(listener)
  }

  click(): void {
    for (const listener of this.listeners) listener({ stopPropagation() {} })
  }

  cloneNode(): FakeElement {
    const clone = new FakeElement(
      this.localName,
      [...this.classList],
      { ...this.dataset },
      this.children.map(child => child.cloneNode())
    )
    for (const [name, value] of this.attributes) clone.attributes.set(name, value)
    clone.textContent = this.textContent
    return clone
  }
}

function el(tag: string, classes: string[] = [], children: FakeElement[] = [], text = ''): FakeElement {
  const element = new FakeElement(tag, classes, {}, children)
  element.textContent = text
  return element
}

/** B站's persistent `.danmaku-menu` plus one danmaku row by uid 12345, and the user blacklist as stored. */
async function openMenu(storedBlacklist: unknown) {
  const template = el('div', ['go-space'], [el('a', [], [el('span', [], [], '个人空间')])])
  template.attributes.set('target', '_blank')
  const list = el('div', ['none-select'], [template])
  const openMenuButton = el('span', ['user-name', 'open-menu'], [], '观众')
  const row = new FakeElement('div', ['chat-item', 'danmaku-item'], {
    uid: '12345',
    uname: '观众',
    danmaku: '好耶',
    type: '0',
  })
  row.appendChild(openMenuButton)
  const body = el('body', [], [el('div', ['danmaku-menu'], [list]), row])

  const clickListeners: ClickListener[] = []
  const userBlacklist = signal(storedBlacklist)
  const hijack = await loadWithMocks<typeof import('./user-blacklist')>(
    new URL('./user-blacklist.ts', import.meta.url),
    {
      './danmaku-stream': { isEmoteDanmaku },
      './log': { appendLog: () => {} },
      './store': {
        autoBlendMessageBlacklist: signal({}),
        autoBlendUserBlacklist: userBlacklist,
        cachedStreamerUid: signal(null),
      },
      './utils': { buildMemeContributeUrl },
    },
    {
      document: {
        addEventListener: (_type: string, listener: ClickListener) => void clickListeners.push(listener),
        removeEventListener: () => {},
        querySelector: (selectors: string) => body.querySelector(selectors),
        querySelectorAll: (selectors: string) => body.querySelectorAll(selectors),
        importNode: (node: FakeElement) => node.cloneNode(),
      },
      Element: FakeElement,
      HTMLElement: FakeElement,
      requestAnimationFrame: (callback: () => void) => callback(),
    }
  )
  hijack.startUserBlacklistHijack()
  for (const listener of clickListeners) listener({ target: openMenuButton, stopPropagation() {} })
  const userItem = list.querySelector('.lc-blacklist-toggle')
  if (!userItem) throw new Error('no blacklist item in the menu')
  return { userBlacklist, userItem, label: userItem.querySelector('span')?.textContent }
}

test('a listed sender’s menu offers removal and removes them', async () => {
  const { userBlacklist, userItem, label } = await openMenu({ 12345: '观众' })
  expect(label).toBe('🟣 解除融入黑名单')
  userItem.click()
  expect(userBlacklist.value).toEqual({})
})

test('a blacklist a hand-edited import stored as a string still offers adding the sender', async () => {
  const { userBlacklist, userItem, label } = await openMenu('')
  expect(label).toBe('🟣 添加融入黑名单')
  userItem.click()
  expect(userBlacklist.value).toEqual({ 12345: '观众' })
})
