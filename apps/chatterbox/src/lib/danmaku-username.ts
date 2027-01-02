import { DEFAULT_DANMAKU_USERNAME_FORMAT } from './const'
import { createEngineHook } from './danmaku-engine'
import { danmakuUsernameEnabled, danmakuUsernameFormat } from './store'
import { isRecord, readPath } from './utils'

/** What a format can show about the sender; `level` and `medal` are the 粉丝勋章's level and name. */
const FIELDS = ['username', 'level', 'medal'] as const
type SenderField = (typeof FIELDS)[number]
/** Each field's text; empty when unknown. */
type DanmakuSender = Record<SenderField, string>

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

/** Matches each run of `token` with the space before it, or after it where it opens the text or a bracket; replace with `$1`. */
function spacedToken(token: string): RegExp {
  return new RegExp(`(^|[[(【（])(?:(?:${token})\\s*)+|(?:\\s*(?:${token}))+`, 'g')
}

const EMPTY_BRACKETS = spacedToken('\\[\\s*\\]|\\(\\s*\\)|【\\s*】|（\\s*）')

/**
 * The parts of `format` before and after `{content}`. A field the sender lacks goes along with the space on one side of it
 * and any brackets left empty; without `{content}`, everything goes before it.
 */
export function splitDanmakuFormat(format: string, sender: DanmakuSender): [before: string, after: string] {
  let layout = format.trim() || DEFAULT_DANMAKU_USERNAME_FORMAT
  const missing = FIELDS.filter(field => !sender[field])
  if (missing.length > 0) {
    layout = layout.replace(spacedToken(`\\{(?:${missing.join('|')})\\}`), '$1').replace(EMPTY_BRACKETS, '$1')
  }
  const [before, ...after] = layout.split('{content}')
  return [before, after.join('')]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A span of `template` with its fields filled in; values land as text nodes, never as HTML. */
function createLabel(template: string, sender: DanmakuSender, colors: Record<SenderField, string>) {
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

// Offscreen, because setting a `<canvas>` element's font makes the page recalculate its styles.
const canvas = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d')
const CHAR_PX = 100
/** Width in em of each character seen in `charFont`. Measuring whole names costs more than the page layout it saves. */
const charWidths = new Map<string, number>()
let charFont = ''

/** Width of `labels` in the font B站 gave `element`, without a page layout; undefined when it can't tell. */
function measureLabels({ style }: HTMLElement, labels: HTMLElement[]): number | undefined {
  const fontSize = Number.parseFloat(style.getPropertyValue('--fontSize'))
  if (!canvas || !fontSize) return undefined
  const font = `${style.getPropertyValue('--fontWeight')} ${CHAR_PX}px ${style.getPropertyValue('--fontFamily')}`
  if (font !== charFont) {
    charFont = font
    canvas.font = font
    charWidths.clear()
  }
  let em = 0
  for (const node of labels.flatMap(label => [...label.childNodes])) {
    const scale = node instanceof HTMLElement ? Number.parseFloat(node.style.fontSize) || 1 : 1
    for (const char of node.textContent ?? '') {
      const width = charWidths.get(char) ?? canvas.measureText(char).width / CHAR_PX
      charWidths.set(char, width)
      em += width * scale
    }
  }
  return Math.ceil(em * fontSize)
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
  const head = createLabel(before, sender, colors)
  const tail = createLabel(after, sender, colors)
  if (before) element.prepend(head)
  if (after) element.append(tail)

  // B站 hides text it can size by character count until it enters. Measuring it on the page would cost a layout each time.
  const labelWidth = element.style.getPropertyValue('--display') ? measureLabels(element, [head, tail]) : undefined
  if (labelWidth === undefined) element.style.removeProperty('--display')
  // B站 sizes an emote's element to its image.
  element.style.width = 'auto'
  element.style.overflow = 'visible'
  // Speed, lanes and removal all follow from this size, so it has to cover the label.
  render.getSize = function (this: unknown) {
    const size: unknown = Reflect.apply(getSize, this, [])
    const width = Number(readPath(size, 'width')) || 0
    const height = Number(readPath(size, 'height')) || 0
    if (labelWidth !== undefined) return { width: width + labelWidth, height }
    const box = element.getBoundingClientRect()
    return { width: Math.max(width, box.width), height: Math.max(height, box.height) }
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

const hook = createEngineHook(danmakuUsernameEnabled, (engine, _msg, handle) => {
  patchRenderer(engine)
  return handle()
})

/** Show who sent each danmaku on the video, in the user's format. */
export function installDanmakuUsername(): void {
  hook.install()
}
