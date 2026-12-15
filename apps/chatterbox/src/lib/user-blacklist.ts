/**
 * Adds 自动融入 blacklist toggles and 贡献烂梗 to B站's `.danmaku-menu` popover.
 * B站 reuses one persistent menu element, so items are re-injected on every open to bind the clicked row.
 */

import { isEmoteDanmaku } from './danmaku-stream'
import { appendLog } from './log'
import { autoBlendMessageBlacklist, autoBlendUserBlacklist, cachedStreamerUid } from './store'
import { buildMemeContributeUrl } from './utils'

const USER_INJECTED_CLASS = 'lc-blacklist-toggle'
const MESSAGE_INJECTED_CLASS = 'lc-blacklist-msg-toggle'
const MEME_INJECTED_CLASS = 'lc-meme-contribute'
const INJECTED_CLASSES = [USER_INJECTED_CLASS, MESSAGE_INJECTED_CLASS, MEME_INJECTED_CLASS]

/** The chat row whose menu was opened; `null` fields get no menu item. */
interface MenuRow {
  uid: string | null
  uname: string | null
  text: string | null
  memeText: string | null
}

let clickHandler: ((e: MouseEvent) => void) | null = null

/** The clicked row, or `null` for clicks that can't open the menu. */
function captureFromClick(e: MouseEvent): MenuRow | null {
  const target = e.target
  // `Element`, not `HTMLElement`: an SVG icon inside `.open-menu` can be the target.
  if (!(target instanceof Element) || !target.closest('.open-menu')) return null
  const item = target.closest<HTMLElement>('[data-uid]')
  if (!item) return { uid: null, uname: null, text: null, memeText: null }
  // `data-danmaku` is only on danmaku rows (not gift/welcome/system); trimmed to match the key `auto-blend` uses.
  const text = item.dataset.danmaku?.trim() || null
  return {
    uid: item.dataset.uid ?? null,
    uname: item.dataset.uname ?? null,
    text,
    memeText: isEmoteDanmaku(item) ? null : text,
  }
}

/** Clone `template` into an item labelled `label` that runs `onClick`, then hides the menu. */
function buildMenuItem(template: HTMLElement, className: string, label: string, onClick: () => void): HTMLElement {
  // Clone for B站's scoped styling; its Vue @click lives on vnodes, so the clone starts inert.
  // `importNode` not `cloneNode`: same deep clone, but typed as the input element.
  const div = document.importNode(template, true)
  div.classList.add(className)
  // First item (`.go-space`) carries `target="_blank"`; we're not a link.
  div.removeAttribute('target')
  for (const a of div.querySelectorAll('a')) a.removeAttribute('href')
  const span = div.querySelector('span')
  if (span) span.textContent = label

  div.addEventListener('click', e => {
    // Don't re-trigger the menu-open listener or count as an outside click.
    e.stopPropagation()
    onClick()

    // Hide, don't remove: the menu is persistent and reused on next open.
    const menu = div.closest<HTMLElement>('.danmaku-menu')
    if (menu) menu.style.display = 'none'
  })

  return div
}

/** Build a menu item that toggles `uid` in `autoBlendUserBlacklist`. */
function buildUserToggleItem(template: HTMLElement, uid: string, uname: string | null): HTMLElement {
  const isBlacklisted = Object.hasOwn(autoBlendUserBlacklist.value, uid)
  const label = isBlacklisted ? '🟣 解除融入黑名单' : '🟣 添加融入黑名单'

  return buildMenuItem(template, USER_INJECTED_CLASS, label, () => {
    const next = { ...autoBlendUserBlacklist.value }
    const display = uname || uid
    if (Object.hasOwn(next, uid)) {
      delete next[uid]
      appendLog(`🚲 已解除融入黑名单：${display}`)
    } else {
      next[uid] = uname ?? ''
      appendLog(`🚲 已加入融入黑名单：${display}`)
    }
    autoBlendUserBlacklist.value = next
  })
}

/** Build a menu item that toggles `text` in `autoBlendMessageBlacklist`. */
function buildMessageToggleItem(template: HTMLElement, text: string): HTMLElement {
  // `Object.hasOwn` not `in`: keys are arbitrary user text, and `in` would match prototype props like "toString".
  const isBlacklisted = Object.hasOwn(autoBlendMessageBlacklist.value, text)
  const label = isBlacklisted ? '🟣 解除融入消息黑名单' : '🟣 添加融入消息黑名单'

  return buildMenuItem(template, MESSAGE_INJECTED_CLASS, label, () => {
    const next = { ...autoBlendMessageBlacklist.value }
    if (Object.hasOwn(next, text)) {
      delete next[text]
      appendLog(`🚲 已解除融入消息黑名单：${text}`)
    } else {
      next[text] = 1
      appendLog(`🚲 已加入融入消息黑名单：${text}`)
    }
    autoBlendMessageBlacklist.value = next
  })
}

/** Build a menu item that opens laplace.live's meme contribution form prefilled with `text`. */
function buildMemeContributeItem(template: HTMLElement, text: string): HTMLElement {
  return buildMenuItem(template, MEME_INJECTED_CLASS, '贡献烂梗', () => {
    window.open(buildMemeContributeUrl(cachedStreamerUid.value, text), '_blank', 'noopener')
  })
}

function ensureItemsInMenu({ uid, uname, text, memeText }: MenuRow): void {
  const list = document.querySelector<HTMLElement>('.danmaku-menu')?.querySelector<HTMLElement>('.none-select')
  if (!list) return

  // Re-inject so click closures reference the just-clicked row, not a previous selection.
  for (const cls of INJECTED_CLASSES) {
    list.querySelector(`.${cls}`)?.remove()
  }
  const template = list.firstElementChild
  if (!(template instanceof HTMLElement)) return

  if (uid) list.appendChild(buildUserToggleItem(template, uid, uname))
  if (text) list.appendChild(buildMessageToggleItem(template, text))
  if (memeText) list.appendChild(buildMemeContributeItem(template, memeText))
}

export function startUserBlacklistHijack(): void {
  if (clickHandler) return

  const handler = (e: MouseEvent) => {
    const row = captureFromClick(e)
    if (!row) return
    // rAF lets Vue flush the username/position update first, so we read the menu B站 just (re)showed.
    requestAnimationFrame(() => {
      if (clickHandler === handler) ensureItemsInMenu(row)
    })
  }
  clickHandler = handler
  document.addEventListener('click', handler, true)
}

export function stopUserBlacklistHijack(): void {
  if (clickHandler) {
    document.removeEventListener('click', clickHandler, true)
    clickHandler = null
  }
  for (const el of document.querySelectorAll(INJECTED_CLASSES.map(cls => `.${cls}`).join(','))) el.remove()
}
