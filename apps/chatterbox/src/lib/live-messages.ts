import type { BilibiliInternal } from '@laplace.live/internal'

import { isRecord } from './utils'

/** Danmaku-socket commands we consume, keyed by `cmd`. */
export interface LiveMessageMap {
  DANMU_MSG: BilibiliInternal.WebSocket.Prod.DANMU_MSG
  SUPER_CHAT_MESSAGE: BilibiliInternal.WebSocket.Prod.SUPER_CHAT_MESSAGE
  SUPER_CHAT_MESSAGE_DELETE: BilibiliInternal.WebSocket.Prod.SUPER_CHAT_MESSAGE_DELETE
}

type LiveCommand = { cmd: string }

const listeners: { [K in keyof LiveMessageMap]: Set<(msg: LiveMessageMap[K]) => void> } = {
  DANMU_MSG: new Set(),
  SUPER_CHAT_MESSAGE: new Set(),
  SUPER_CHAT_MESSAGE_DELETE: new Set(),
}

const stats = { installed: false, commands: 0, lastAt: 0, byCmd: new Map<string, number>() }

export interface LiveMessageStats {
  /** The tap wraps this page's `JSON.parse`. */
  installed: boolean
  /** Socket commands of any type parsed through the tap. */
  commands: number
  lastAt: number | null
  /** Count per command, most frequent first. */
  byCmd: [cmd: string, count: number][]
}

/** What the tap has seen since page load, for the settings 调试 section. */
export function getLiveMessageStats(): LiveMessageStats {
  return {
    installed: stats.installed,
    commands: stats.commands,
    lastAt: stats.lastAt || null,
    byCmd: Array.from(stats.byCmd).sort((a, b) => b[1] - a[1]),
  }
}

function isLiveCommand(value: unknown): value is LiveCommand {
  return isRecord(value) && typeof value.cmd === 'string'
}

// Only what routing needs is checked; `notify` contains a consumer that throws on a missing deeper field.
function isDanmuMsg(value: LiveCommand): value is LiveMessageMap['DANMU_MSG'] {
  return 'info' in value && Array.isArray(value.info)
}

function isSuperChat(value: LiveCommand): value is LiveMessageMap['SUPER_CHAT_MESSAGE'] {
  return 'data' in value && isRecord(value.data) && typeof value.data.id === 'number'
}

function isSuperChatDelete(value: LiveCommand): value is LiveMessageMap['SUPER_CHAT_MESSAGE_DELETE'] {
  return 'data' in value && isRecord(value.data) && Array.isArray(value.data.ids)
}

function notify<K extends keyof LiveMessageMap>(cmd: K, msg: LiveMessageMap[K]): void {
  for (const handler of listeners[cmd]) {
    try {
      handler(msg)
    } catch (err) {
      console.error(`[LAPLACE Chatterbox] ${cmd} handler failed:`, err)
    }
  }
}

function route(value: unknown): void {
  if (!isLiveCommand(value)) return
  // 大弹幕 arrive as `DANMU_MSG:3:7:1:1:1:1`; `DANMU_MSG_MIRROR` is a different command.
  const cmd = value.cmd.startsWith('DANMU_MSG:') ? 'DANMU_MSG' : value.cmd
  stats.commands++
  stats.lastAt = Date.now()
  stats.byCmd.set(cmd, (stats.byCmd.get(cmd) ?? 0) + 1)
  if (cmd === 'DANMU_MSG') {
    if (isDanmuMsg(value)) notify('DANMU_MSG', value)
  } else if (cmd === 'SUPER_CHAT_MESSAGE') {
    if (isSuperChat(value)) notify('SUPER_CHAT_MESSAGE', value)
  } else if (cmd === 'SUPER_CHAT_MESSAGE_DELETE') {
    if (isSuperChatDelete(value)) notify('SUPER_CHAT_MESSAGE_DELETE', value)
  }
}

/**
 * Subscribe to one danmaku-socket command as B站 parses it. Handlers run inside that parse:
 * keep them light, and never mutate `msg`, which is the object B站 goes on to render.
 */
export function onLiveMessage<K extends keyof LiveMessageMap>(
  cmd: K,
  handler: (msg: LiveMessageMap[K]) => void
): () => void {
  const set = listeners[cmd]
  set.add(handler)
  return () => {
    set.delete(handler)
  }
}

const tapped = new WeakSet<object>()

/**
 * Wrap `json.parse` so each danmaku-socket command reaches {@link onLiveMessage}: B站's player parses every
 * socket message once with the page's global `JSON.parse`. Returns and throws exactly what `parse` would,
 * since a throw makes B站 retry the parse and then drop the message.
 */
export function installLiveMessageTap(json: { parse: JSON['parse'] }): void {
  if (tapped.has(json)) return
  tapped.add(json)
  stats.installed = true
  const nativeParse = json.parse
  json.parse = function (this: unknown, ...args: Parameters<JSON['parse']>) {
    const value = Reflect.apply(nativeParse, this, args)
    try {
      route(value)
    } catch (err) {
      console.error('[LAPLACE Chatterbox] live message routing failed:', err)
    }
    return value
  }
}
