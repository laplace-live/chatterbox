import { expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import type { ComponentChild } from 'preact'

import { bundle, importFresh } from '../../testing/bundle'
import { FakeNode } from '../../testing/fake-dom'
import { loadWithMocks } from '../../testing/load-with-mocks'
import { findVNodes } from '../../testing/vnodes'

type Menu = typeof import('./dropdown-menu') & Pick<typeof import('preact'), 'h' | 'render'>

const ENTRY = join(import.meta.dir, '__dropdown-menu-entry__.ts')

/** The menu items and Preact as one bundle, so `render` drives the same Preact the items use. */
const code = await bundle(ENTRY, { [ENTRY]: "export * from './dropdown-menu'\nexport { h, render } from 'preact'" })

// A hand-edited settings import can store 0 for these boolean settings.
const imported = JSON.parse('{"superChatHideRead":0,"giftTabSortByPrice":0}')

async function mount(build: (menu: Menu) => ComponentChild): Promise<FakeNode> {
  const menu = await importFresh<Menu>(code)
  const root = new FakeNode(1, 'div')
  menu.render(build(menu), root)
  return root
}

test('a checkbox item stored as 0 renders no stray "0"', async () => {
  const root = await mount(({ h, DropdownMenuCheckboxItem }) =>
    h(DropdownMenuCheckboxItem, {
      checked: imported.superChatHideRead,
      onCheckedChange: () => {},
      children: '隐藏已读',
    })
  )
  expect(root.textContent).toBe('隐藏已读')
  expect(root.has('svg')).toBe(false)
  expect(root.find('button')?.attributes.get('aria-checked')).toBe('false')
})

test('a radio item stored as 0 renders no stray "0"', async () => {
  const root = await mount(({ h, DropdownMenuRadioItem }) =>
    h(DropdownMenuRadioItem, { checked: imported.giftTabSortByPrice, onSelect: () => {}, children: '按价格排序' })
  )
  expect(root.textContent).toBe('按价格排序')
  expect(root.has('svg')).toBe(false)
  expect(root.find('button')?.attributes.get('aria-checked')).toBe('false')
})

test('a link item is a menu item that opens a new tab, with an icon in the leading slot', async () => {
  const root = await mount(({ h, DropdownMenuLinkItem }) =>
    h(DropdownMenuLinkItem, { href: 'https://space.bilibili.com/2', children: '哔哩哔哩空间…' })
  )
  const link = root.find('a')
  expect(link?.attributes.get('role')).toBe('menuitem')
  expect(link?.attributes.get('href')).toBe('https://space.bilibili.com/2')
  expect(link?.attributes.get('target')).toBe('_blank')
  expect(link?.childNodes[0]?.has('svg')).toBe(true)
  expect(root.textContent).toBe('哔哩哔哩空间…')
})

test('checked items still show their mark', async () => {
  const root = await mount(({ h, DropdownMenuCheckboxItem, DropdownMenuRadioItem }) =>
    h('div', null, [
      h(DropdownMenuCheckboxItem, { checked: true, onCheckedChange: () => {}, children: '倒序' }),
      h(DropdownMenuRadioItem, { checked: true, onSelect: () => {}, children: '按时间排序' }),
    ])
  )
  const [checkbox, radio] = root.childNodes[0]?.childNodes ?? []
  expect(checkbox?.has('svg')).toBe(true)
  expect(radio?.has('svg')).toBe(true)
  expect(checkbox?.attributes.get('aria-checked')).toBe('true')
  expect(radio?.attributes.get('aria-checked')).toBe('true')
})

test('Escape closes only this menu, and only once an IME has nothing left to cancel', async () => {
  const onClose = mock(() => {})
  const Stub = () => null
  const menu = await loadWithMocks<typeof import('./dropdown-menu')>(new URL('./dropdown-menu.tsx', import.meta.url), {
    '@tabler/icons-preact': { IconCheck: Stub, IconCircleFilled: Stub, IconExternalLink: Stub },
    cn: { cn: () => '' },
    preact: { cloneElement: () => null, createContext: () => ({ Provider: Stub }) },
    'preact/hooks': { useContext: () => onClose, useEffect: () => {}, useRef: () => ({ current: null }) },
    '../../lib/list-focus': { moveListFocus: () => {} },
    './popover': { Popover: Stub, PopoverContent: Stub, PopoverTrigger: Stub },
    './separator': { Separator: Stub },
  })
  const [list] = findVNodes(
    menu.DropdownMenuContent({ label: '用户菜单', onClose, children: null }),
    ({ props }) => props.label === '用户菜单'
  )
  if (typeof list?.type !== 'function') throw new Error('menu rendered no list')
  const onKeyDown = findVNodes(list.type(list.props), ({ props }) => props.role === 'menu')[0]?.props.onKeyDown
  if (typeof onKeyDown !== 'function') throw new Error('menu handles no keys')

  const stopPropagation = mock(() => {})
  onKeyDown({ key: 'Escape', isComposing: true, stopPropagation })
  expect(onClose).not.toHaveBeenCalled()
  onKeyDown({ key: 'Escape', isComposing: false, stopPropagation })
  expect(onClose).toHaveBeenCalledTimes(1)
  // A popover it was opened from closes on Escape too, from a document listener.
  expect(stopPropagation).toHaveBeenCalledTimes(2)
})
