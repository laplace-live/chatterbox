import { effect as signalEffect } from '@preact/signals'

import { showConfirm } from '../components/ui/alert-dialog'
import { type DanmakuEvent, findRecentDanmaku, subscribeDanmakuRows } from './danmaku-stream'
import { emoticonSendBlock, formatEmoticonSendBlock, isEmoticonUnique } from './emoticon'
import { isLlmReady, polishWithLlm } from './llm-tasks'
import { appendLog } from './log'
import { runManualSend } from './normal-send'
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
import { buildMemeContributeUrl, errorMessage } from './utils'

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

const BUTTONS = [
  { action: 'steal', label: '偷', title: '偷弹幕到发送框' },
  { action: 'repeat', label: '+1', title: '+1 发送弹幕' },
]

function injectButtons(node: HTMLElement, sendable: Sendable): void {
  if (node.querySelector(`.${MARKER}`)) return
  const anchor = node.querySelector('.danmaku-item-right')
  if (!anchor) return

  const container = document.createElement('span')
  container.className = MARKER
  container.dataset.msg = sendable.msg
  if (sendable.emote) container.dataset.emote = '1'
  for (const { action, label, title } of BUTTONS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = label
    btn.title = title
    btn.dataset.action = action
    container.appendChild(btn)
  }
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

async function handleRepeat(sendable: Sendable, click: MouseEvent): Promise<void> {
  if (blockUnsendableEmote(sendable, '+1')) return
  const anchor = { x: click.clientX, y: click.clientY }
  const { msg } = sendable
  // YOLO (shared with 常规发送) polishes before the confirm so it shows what's sent; never an emote, whose opaque
  // `emoticon_unique` B站 would echo as plain text once polished.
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
      appendLog(`🔴 +1 AI 润色失败：${errorMessage(err)}`)
      return
    }
  }

  if (danmakuDirectConfirm.value) {
    const confirmed = await showConfirm({ title: '确认发送以下弹幕？', body: toSend, confirmText: '发送', anchor })
    if (!confirmed) return
  }

  await runManualSend(async (roomId, csrfToken) => {
    // Replacements could corrupt an `emoticon_unique`; normal send and 自动融入 skip them for emotes too.
    const processed = isEmote ? toSend : applyReplacements(toSend)
    const result = await enqueueDanmaku(processed, roomId, csrfToken, SendPriority.MANUAL, 'repeat')
    // Show `original → final` when polish or replacement changed the text.
    const display = msg !== processed ? `${msg} → ${processed}` : processed
    appendLog(result, '+1', display)
  }, '🔴 +1 出错')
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
  else if (action === 'repeat') void handleRepeat(sendable, e)
}

function closeNativeContextMenu(): void {
  Array.from(document.querySelectorAll('li'))
    .find(li => li.textContent?.trim() === '关闭')
    ?.click()
}

/** A menu item styled like `source` that runs `onClick`, then closes the menu. */
function createContextMenuItem(source: HTMLLIElement, label: string, onClick: (e: MouseEvent) => void): HTMLLIElement {
  const item = document.createElement('li')
  item.className = source.className
  item.setAttribute(MENU_ITEM_ATTR, '')
  item.textContent = label
  item.onclick = e => {
    onClick(e)
    closeNativeContextMenu()
  }
  return item
}

function tryInjectContextMenuItems(li: HTMLLIElement): void {
  if (li.textContent?.trim() !== '复制弹幕') return

  const ul = li.parentElement
  if (!ul) return
  // The player reuses its menu, so items bound to the last right-clicked danmaku must go.
  for (const stale of ul.querySelectorAll(`[${MENU_ITEM_ATTR}]`)) stale.remove()

  // The player menu labels a danmaku by its text alone (an emote's is its display name), so look the danmaku up.
  const text = ul.parentElement?.querySelector('span')?.textContent?.trim()
  if (!text) return
  const recent = findRecentDanmaku(text)
  const isEmote = recent?.isEmote ?? false
  const sendable = recent ? eventToSendable(recent) : { msg: text, emote: false }

  const items: HTMLLIElement[] = []
  if (sendable && canOffer(sendable)) {
    items.push(
      createContextMenuItem(li, '弹幕 +1', e => void handleRepeat(sendable, e)),
      createContextMenuItem(li, '偷弹幕', () => handleSteal(sendable))
    )
  }
  if (!isEmote) {
    items.push(
      createContextMenuItem(li, '贡献烂梗', () => {
        window.open(buildMemeContributeUrl(cachedStreamerUid.value, text), '_blank', 'noopener')
      })
    )
  }
  ul.prepend(...items)
}

/** Undoes {@link startDanmakuDirect}; set while +1模式 runs. */
let teardown: (() => void) | null = null

function handleContextMenu(): void {
  requestAnimationFrame(() => {
    // +1模式 may have stopped, and cleaned up, since this right-click.
    if (!teardown) return
    for (const li of document.querySelectorAll<HTMLLIElement>('li')) tryInjectContextMenuItems(li)
  })
}

export function startDanmakuDirect(): void {
  if (teardown) return

  const disposeAlwaysShow = signalEffect(() => {
    document.documentElement.classList.toggle('laplace-dm-direct-always', danmakuDirectAlwaysShow.value)
  })

  // Rows that rendered while the emote list was loading got buttons on trust; drop the ones this account can't send.
  const disposeEmoteList = signalEffect(() => {
    if (cachedEmoticonPackages.value.length === 0) return
    for (const box of document.querySelectorAll<HTMLElement>(`.${MARKER}[data-emote="1"]`)) {
      if (!box.dataset.msg || emoticonSendBlock(box.dataset.msg) !== null) box.remove()
    }
  })

  document.addEventListener('contextmenu', handleContextMenu)

  let detach: (() => void) | undefined
  const unsubscribe = subscribeDanmakuRows({
    onAttach: container => {
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = STYLE
      document.head.appendChild(style)
      container.addEventListener('click', handleDelegatedClick, true)
      detach = () => {
        container.removeEventListener('click', handleDelegatedClick, true)
        style.remove()
      }
    },
    onRow: ({ node, event }) => {
      if (!danmakuDirectMode.value) return
      const sendable = eventToSendable(event)
      if (sendable && canOffer(sendable)) injectButtons(node, sendable)
    },
  })

  teardown = () => {
    document.removeEventListener('contextmenu', handleContextMenu)
    disposeAlwaysShow()
    document.documentElement.classList.remove('laplace-dm-direct-always')
    disposeEmoteList()
    unsubscribe()
    detach?.()
  }
}

export function stopDanmakuDirect(): void {
  // An open or reused native menu would otherwise keep working items after +1模式 is off.
  for (const el of document.querySelectorAll(`li[${MENU_ITEM_ATTR}]`)) el.remove()
  teardown?.()
  teardown = null
  for (const el of document.querySelectorAll(`.${MARKER}`)) el.remove()
}
