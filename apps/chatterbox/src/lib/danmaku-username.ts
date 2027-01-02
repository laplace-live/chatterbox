import { DEFAULT_DANMAKU_USERNAME_FORMAT } from './const'
import { createEngineHook } from './danmaku-engine'
import { onLiveMessage } from './live-messages'
import { danmakuUsernameEnabled, danmakuUsernameFormat } from './store'
import { isRecord, readPath } from './utils'

/** What a format can show about the sender; empty when unknown. */
interface DanmakuSender {
  username: string
  /** 粉丝勋章 level. */
  level: string
  /** 粉丝勋章 name. */
  medal: string
}

const FIELDS = ['username', 'level', 'medal'] as const satisfies (keyof DanmakuSender)[]
const FIELD_TOKEN = new RegExp(`(\\{(?:${FIELDS.join('|')})\\})`)

// The engine's `mode`s whose element is the plain text or emote: 滚动, 底部, 顶部 and 逆向, then text with an icon before or
// after it, and an emote. `rawMode` is the position; activity effects (2001, 2017, …) draw their text in their own ways.
const POSITION_MODES: readonly unknown[] = [1, 4, 5, 6]
const LABELLED_MODES: readonly unknown[] = [...POSITION_MODES, 2008, 2009, 2014]

const patchedManagers = new WeakSet<object>()
const stats = { patched: false, labelled: 0 }
let rendererIncompatible = false

export interface DanmakuUsernameStats {
  enabled: boolean
  /** B站's danmaku renderer is wrapped. */
  patched: boolean
  /** The engine or its renderer lacks what the wrap needs. */
  incompatible: boolean
  /** Danmaku given a username since page load. */
  labelled: number
}

/** Hook status for the settings 调试 section. */
export function getDanmakuUsernameStats(): DanmakuUsernameStats {
  const incompatible = hook.status.incompatible || rendererIncompatible
  return { enabled: danmakuUsernameEnabled.value, ...stats, incompatible }
}

/**
 * The parts of `format` before and after `{content}`. A field the sender lacks goes along with the space next to it and
 * any brackets left empty; without `{content}`, everything goes before it.
 */
export function splitDanmakuFormat(format: string, sender: DanmakuSender): [before: string, after: string] {
  let layout = format.trim() || DEFAULT_DANMAKU_USERNAME_FORMAT
  const missing = FIELDS.filter(field => !sender[field])
  for (const field of missing) layout = layout.replace(new RegExp(`\\s+\\{${field}\\}|\\{${field}\\}\\s*`, 'g'), '')
  if (missing.length > 0) layout = layout.replace(/(?:\[\s*\]|\(\s*\)|【\s*】|（\s*）)\s*/g, '')
  const [before, ...after] = layout.split('{content}')
  return [before, after.join('')]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Insert `template` into `element` with its fields filled in; values land as text nodes, never as HTML. */
function createLabel(template: string, sender: DanmakuSender, colors: Record<keyof DanmakuSender, string>) {
  const label = document.createElement('span')
  for (const token of template.split(FIELD_TOKEN)) {
    const field = FIELDS.find(name => token === `{${name}}`)
    if (!field) {
      label.append(token)
      continue
    }
    const value = document.createElement('span')
    value.textContent = sender[field]
    value.style.color = colors[field]
    if (field !== 'username') value.style.fontSize = '0.75em'
    label.append(value)
  }
  return label
}

/** Add the sender to a danmaku B站 has just rendered but not yet measured; false when it's one we leave alone. */
function labelDanmaku(render: unknown): boolean {
  if (!isRecord(render)) return false
  const { element, textData, getSize } = render
  if (!(element instanceof HTMLElement) || !isRecord(textData) || typeof getSize !== 'function') return false
  if (!POSITION_MODES.includes(textData.rawMode) || !LABELLED_MODES.includes(textData.mode)) return false

  const user = readPath(textData, 'modeInfo', 'user')
  const medal = readPath(user, 'medal')
  const level = Number(readPath(medal, 'level'))
  const sender: DanmakuSender = {
    // Sends from B站's own input box carry no `uname`.
    username: text(textData.uname) || text(readPath(user, 'base', 'name')),
    level: level > 0 ? String(level) : '',
    medal: text(readPath(medal, 'name')),
  }
  if (!sender.username) return false
  const [before, after] = splitDanmakuFormat(danmakuUsernameFormat.value, sender)
  if (!before && !after) return false

  const medalColor = text(readPath(medal, 'v2_medal_color_level'))
  const colors = {
    // B站's color for the sender's 大航海 level; blank for everyone else, who keep the danmaku's own.
    username: text(readPath(user, 'base', 'name_color_str')),
    level: medalColor,
    medal: medalColor,
  }
  if (before) element.prepend(createLabel(before, sender, colors))
  if (after) element.append(createLabel(after, sender, colors))

  // B站 sizes an emote's element to its image, and hides text it can measure by character count until it enters.
  element.style.width = 'auto'
  element.style.overflow = 'visible'
  element.style.removeProperty('--display')
  // Speed, lanes and removal all follow from this size, so it has to cover the label.
  render.getSize = function (this: unknown) {
    const size: unknown = Reflect.apply(getSize, this, [])
    const box = element.getBoundingClientRect()
    return {
      width: Math.max(Number(readPath(size, 'width')) || 0, box.width),
      height: Math.max(Number(readPath(size, 'height')) || 0, box.height),
    }
  }
  return true
}

/** Wrap the `buildRender` that creates every danmaku of this engine. */
function patchRenderer(engine: unknown): void {
  const core = readPath(engine, 'danmaku', 'core')
  // B站 creates the renderer asynchronously, and draws nothing until then.
  if (core === null) return
  const manager = readPath(core, 'manager')
  const buildRender = readPath(manager, 'buildRender')
  rendererIncompatible = typeof buildRender !== 'function'
  if (!isRecord(manager) || typeof buildRender !== 'function' || patchedManagers.has(manager)) return
  patchedManagers.add(manager)
  stats.patched = true
  manager.buildRender = function (this: unknown, ...args: unknown[]) {
    const render: unknown = Reflect.apply(buildRender, this, args)
    try {
      if (danmakuUsernameEnabled.value && labelDanmaku(render)) stats.labelled++
    } catch (err) {
      console.error('[LAPLACE Chatterbox] danmaku username failed:', err)
    }
    return render
  }
}

const hook = createEngineHook((engine, _msg, handle) => {
  patchRenderer(engine)
  return handle()
})

/** Show who sent each danmaku on the video, in the user's format. */
export function installDanmakuUsername(): void {
  onLiveMessage('DANMU_MSG', () => {
    if (danmakuUsernameEnabled.value) hook.patch()
  })
}
