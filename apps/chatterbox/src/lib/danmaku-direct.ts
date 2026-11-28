import { effect as signalEffect } from '@preact/signals'

import { showConfirm } from '../components/ui/alert-dialog'
import { ensureRoomId, getCsrfToken } from './api'
import { type DanmakuEvent, findRecentDanmaku, subscribeDanmakuRows } from './danmaku-stream'
import { emoticonSendBlock, formatEmoticonSendBlock, isEmoticonUnique } from './emoticon'
import { isLlmReady, polishWithLlm } from './llm-tasks'
import { appendLog } from './log'
import { applyReplacements } from './replacement'
import { enqueueDanmaku, SendPriority } from './send-queue'
import {
  activeTab,
  cachedEmoticonPackages,
  cachedStreamerUid,
  danmakuDirectAlwaysShow,
  danmakuDirectConfirm,
  danmakuDirectMode,
  dialogOpen,
  fasongText,
  normalSendYolo,
} from './store'
import { buildMemeContributeUrl } from './utils'

const MARKER = 'laplace-dm-direct'
const STYLE_ID = 'laplace-dm-direct-style'
const MENU_ITEM_ATTR = 'data-laplace-dm-direct-item'

const STYLE = `
.${MARKER} {
  display: inline-flex;
  vertical-align: middle;
  margin-left: 2px;
  gap: 2px;
  opacity: 0;
  transition: opacity .15s;
  -webkit-user-select: none;
  user-select: none;
}
.chat-item.danmaku-item:hover .${MARKER} {
  opacity: 1;
}
.${MARKER} button {
  all: unset;
  cursor: pointer;
  padding: 2px;
  border: 1px solid currentColor;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  line-height: 1;
  color: inherit;
  opacity: .35;
  transition: opacity .1s;
  -webkit-user-select: none;
  user-select: none;
}
.${MARKER} button:hover {
  opacity: 1;
}
html.laplace-dm-direct-always .${MARKER} {
  opacity: 1;
}
`

interface Sendable {
  msg: string
  /** `msg` is an `emoticon_unique`. */
  emote: boolean
}

/** What 偷/+1 would send for an event; null if unreconstructable. Reply danmakus get an `@target ` prefix. */
function eventToSendable(ev: DanmakuEvent): Sendable | null {
  // An emote's text is only its display name (e.g. "应援"), which +1 would post as literal text.
  if (ev.isEmote) return ev.emoticonUnique ? { msg: ev.emoticonUnique, emote: true } : null
  if (!ev.isReply) return { msg: ev.text, emote: false }
  return ev.replyUname ? { msg: `@${ev.replyUname} ${ev.text}`, emote: false } : null
}

/** No 偷/+1 for an emote this account can't send; while the emote list is still loading, the click checks again. */
function canOffer(sendable: Sendable): boolean {
  if (!sendable.emote) return true
  const block = emoticonSendBlock(sendable.msg)
  return block === null || block === 'loading'
}

/** Log why this account can't send an emote; true when blocked. */
function blockUnsendableEmote(sendable: Sendable, label: string): boolean {
  const block = sendable.emote ? formatEmoticonSendBlock(sendable.msg, label) : null
  if (block) appendLog(block)
  return block !== null
}

function injectButtons(node: HTMLElement, sendable: Sendable): void {
  if (node.querySelector(`.${MARKER}`)) return
  const anchor = node.querySelector('.danmaku-item-right')
  if (!anchor) return

  const container = document.createElement('span')
  container.className = MARKER
  container.dataset.msg = sendable.msg
  if (sendable.emote) container.dataset.emote = '1'

  const stealBtn = document.createElement('button')
  stealBtn.type = 'button'
  stealBtn.textContent = '偷'
  stealBtn.title = '偷弹幕到发送框'
  stealBtn.dataset.action = 'steal'

  const repeatBtn = document.createElement('button')
  repeatBtn.type = 'button'
  repeatBtn.textContent = '+1'
  repeatBtn.title = '+1 发送弹幕'
  repeatBtn.dataset.action = 'repeat'

  container.appendChild(stealBtn)
  container.appendChild(repeatBtn)
  anchor.after(container)
}

function handleSteal(sendable: Sendable): void {
  if (blockUnsendableEmote(sendable, '偷')) return
  const { msg } = sendable
  fasongText.value = msg
  activeTab.value = 'fasong'
  dialogOpen.value = true
  appendLog(`🥷 偷: ${msg}`)
}

async function handleRepeat(sendable: Sendable, anchor?: { x: number; y: number }): Promise<void> {
  if (blockUnsendableEmote(sendable, '+1')) return
  const { msg } = sendable
  // +1 YOLO shares the 常规发送 toggle/prompt (`normalSendYolo`).
  // Polish runs before the confirm dialog so the body shows what's actually sent.
  // Emote +1 skips polish: `dataset.msg` is the opaque `emoticon_unique`; polishing it makes B站 echo it as plain text.
  const isEmote = sendable.emote || isEmoticonUnique(msg)
  let toSend = msg
  if (normalSendYolo.value && !isEmote) {
    if (!isLlmReady('normalSend')) {
      // Refuse rather than fall back to raw send — user opted into YOLO.
      appendLog('❌ +1 YOLO 模式已开启，但 LLM 配置不完整，本次跳过')
      return
    }
    try {
      const polished = await polishWithLlm('normalSend', msg)
      if (!polished.trim()) {
        appendLog('⚠️ +1 AI 返回为空，本次跳过')
        return
      }
      appendLog(`✨ +1 AI 润色：${msg} → ${polished}`)
      toSend = polished
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      appendLog(`🔴 +1 AI 润色失败：${errMsg}`)
      return
    }
  }

  if (danmakuDirectConfirm.value) {
    const confirmed = await showConfirm({ title: '确认发送以下弹幕？', body: toSend, confirmText: '发送', anchor })
    if (!confirmed) return
  }

  try {
    const roomId = await ensureRoomId()
    const csrfToken = getCsrfToken()
    if (!csrfToken) {
      appendLog('❌ 未找到登录信息，请先登录 Bilibili')
      return
    }
    // Replacements could corrupt an `emoticon_unique`; normal send and 自动融入 skip them for emotes too.
    const processed = isEmote ? toSend : applyReplacements(toSend)
    const result = await enqueueDanmaku(processed, roomId, csrfToken, SendPriority.MANUAL, 'repeat')
    // Show `original → final` when polish or replacement changed the text.
    const display = msg !== processed ? `${msg} → ${processed}` : processed
    appendLog(result, '+1', display)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    appendLog(`🔴 +1 出错：${message}`)
  }
}

function handleDelegatedClick(e: MouseEvent): void {
  const target = e.target
  if (!(target instanceof HTMLElement)) return
  const btn = target.closest<HTMLElement>(`.${MARKER} button`)
  if (!btn) return
  e.stopPropagation()
  const container = btn.closest<HTMLElement>(`.${MARKER}`)
  const msg = container?.dataset.msg
  if (!msg) return
  const sendable = { msg, emote: container?.dataset.emote === '1' }
  const action = btn.dataset.action
  if (action === 'steal') handleSteal(sendable)
  else if (action === 'repeat') {
    void handleRepeat(sendable, { x: e.clientX, y: e.clientY })
  }
}

let unsubscribe: (() => void) | null = null
let styleEl: HTMLStyleElement | null = null
let attachedContainer: HTMLElement | null = null
let alwaysShowDispose: (() => void) | null = null
let emoteListDispose: (() => void) | null = null
let contextMenuHandler: (() => void) | null = null

function closeNativeContextMenu(): void {
  for (const li of document.querySelectorAll('li')) {
    if (li.textContent?.trim() === '关闭') {
      li.click()
      return
    }
  }
}

function createContextMenuItem(source: HTMLLIElement, label: string): HTMLLIElement {
  const item = document.createElement('li')
  item.className = source.className
  item.setAttribute(MENU_ITEM_ATTR, '')
  item.textContent = label
  return item
}

function tryInjectContextMenuItems(li: HTMLLIElement): void {
  if (li.textContent?.trim() !== '复制弹幕') return

  const ul = li.parentElement
  if (!ul) return
  // The player reuses its menu, so items bound to the last right-clicked danmaku must go.
  for (const stale of Array.from(ul.querySelectorAll(`[${MENU_ITEM_ATTR}]`))) stale.remove()

  // The player menu labels a danmaku by its text alone (an emote's is its display name), so look the danmaku up.
  const text = ul.parentElement?.querySelector('span')?.textContent?.trim()
  if (!text) return
  const recent = findRecentDanmaku(text)
  const isEmote = recent?.isEmote ?? false
  const sendable = recent ? eventToSendable(recent) : { msg: text, emote: false }

  const items: HTMLLIElement[] = []
  if (sendable && canOffer(sendable)) {
    const repeatEl = createContextMenuItem(li, '弹幕 +1')
    repeatEl.onclick = (e: MouseEvent) => {
      void handleRepeat(sendable, { x: e.clientX, y: e.clientY })
      closeNativeContextMenu()
    }
    const stealEl = createContextMenuItem(li, '偷弹幕')
    stealEl.onclick = () => {
      handleSteal(sendable)
      closeNativeContextMenu()
    }
    items.push(repeatEl, stealEl)
  }
  if (!isEmote) {
    const contributeEl = createContextMenuItem(li, '贡献烂梗')
    contributeEl.onclick = () => {
      window.open(buildMemeContributeUrl(cachedStreamerUid.value, text), '_blank', 'noopener')
      closeNativeContextMenu()
    }
    items.push(contributeEl)
  }
  for (const item of items.reverse()) ul.insertBefore(item, ul.firstChild)
}

function initContextMenuHijack(): void {
  if (contextMenuHandler) return

  contextMenuHandler = () => {
    requestAnimationFrame(() => {
      // +1模式 may have stopped, and cleaned up, since this right-click.
      if (!contextMenuHandler) return
      for (const li of document.querySelectorAll<HTMLLIElement>('li')) {
        tryInjectContextMenuItems(li)
      }
    })
  }

  document.addEventListener('contextmenu', contextMenuHandler)
}

function stopContextMenuHijack(): void {
  if (contextMenuHandler) {
    document.removeEventListener('contextmenu', contextMenuHandler)
    contextMenuHandler = null
  }
  // An open or reused native menu would otherwise keep working items after +1模式 is off.
  for (const el of Array.from(document.querySelectorAll(`li[${MENU_ITEM_ATTR}]`))) {
    el.remove()
  }
}

export function startDanmakuDirect(): void {
  if (unsubscribe) return

  alwaysShowDispose = signalEffect(() => {
    document.documentElement.classList.toggle('laplace-dm-direct-always', danmakuDirectAlwaysShow.value)
  })

  // Rows that rendered while the emote list was loading got buttons on trust; drop the ones this account can't send.
  emoteListDispose = signalEffect(() => {
    if (cachedEmoticonPackages.value.length === 0) return
    for (const box of Array.from(document.querySelectorAll<HTMLElement>(`.${MARKER}[data-emote="1"]`))) {
      if (!box.dataset.msg || emoticonSendBlock(box.dataset.msg) !== null) box.remove()
    }
  })

  initContextMenuHijack()

  unsubscribe = subscribeDanmakuRows({
    onAttach: container => {
      styleEl = document.createElement('style')
      styleEl.id = STYLE_ID
      styleEl.textContent = STYLE
      document.head.appendChild(styleEl)

      attachedContainer = container
      container.addEventListener('click', handleDelegatedClick, true)
    },
    onRow: ({ node, event }) => {
      if (!danmakuDirectMode.value) return
      const sendable = eventToSendable(event)
      if (sendable && canOffer(sendable)) injectButtons(node, sendable)
    },
    emitExisting: true,
  })
}

export function stopDanmakuDirect(): void {
  stopContextMenuHijack()
  if (alwaysShowDispose) {
    alwaysShowDispose()
    alwaysShowDispose = null
    document.documentElement.classList.remove('laplace-dm-direct-always')
  }
  emoteListDispose?.()
  emoteListDispose = null
  if (unsubscribe) {
    unsubscribe()
    unsubscribe = null
  }
  if (attachedContainer) {
    attachedContainer.removeEventListener('click', handleDelegatedClick, true)
    attachedContainer = null
  }
  if (styleEl) {
    styleEl.remove()
    styleEl = null
  }
  for (const el of Array.from(document.querySelectorAll(`.${MARKER}`))) {
    el.remove()
  }
}
