import { unsafeWindow } from '$'
import { onLiveMessage } from './live-messages'
import { selfDanmakuBorder } from './store'
import { isRecord, readPath } from './utils'

// B站 page globals; narrowed where read.
declare global {
  interface Window {
    LiveDanmakuEngine?: unknown
    BilibiliLive?: unknown
  }
}

/** B站's box color for danmaku sent from its own input box (`#66FFFF`). */
const SELF_BORDER_COLOR = 0x66ffff

const patchedPrototypes = new WeakSet<object>()
const boxingLayers = new WeakSet<object>()
const stats = { patched: false, boxed: 0 }
let engineIncompatible = false
/** Set by the latest own echo whose danmaku layer had no `add` to box. */
let layerIncompatible = false
/** True while the engine handles an own echo, so the layer's `add` boxes what it gets. */
let boxing = false

export interface SelfDanmakuBorderStats {
  enabled: boolean
  /** B站's danmaku engine is wrapped. */
  patched: boolean
  /** The engine or its danmaku layer lacks what the wrap needs. */
  incompatible: boolean
  /** Danmaku boxed since page load. */
  boxed: number
}

/** Hook status for the settings 调试 section. */
export function getSelfDanmakuBorderStats(): SelfDanmakuBorderStats {
  return { enabled: selfDanmakuBorder.value, ...stats, incompatible: engineIncompatible || layerIncompatible }
}

function idString(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const id = String(value)
  return id === '' || id === '0' ? undefined : id
}

/**
 * True for a DANMU_MSG this viewer sent that B站 didn't draw itself. B站 draws its own sends boxed right away and drops their
 * echo by the page's `rnd`; ours carry another `rnd`. Mirrors the engine's own sender test, anonymous rooms included.
 */
function isOwnEcho(opts: Record<string, unknown>, msg: unknown): boolean {
  const info: unknown =
    isRecord(msg) && typeof msg.cmd === 'string' && msg.cmd.startsWith('DANMU_MSG') ? msg.info : null
  const meta: unknown = Array.isArray(info) ? info[0] : null
  const sender: unknown = Array.isArray(info) ? info[2] : null
  if (!Array.isArray(meta) || !Array.isArray(sender) || String(meta[5]) === String(opts.rnd)) return false
  const uid = idString(sender[0])
  if (uid !== undefined && uid === idString(opts.userId)) return true
  const anonUid = idString(readPath(unsafeWindow.BilibiliLive, 'ANON_UID'))
  return (
    anonUid !== undefined && (uid === anonUid || idString(readPath(meta[15], 'user', 'anon', 'anon_uid')) === anonUid)
  )
}

/** The engine's danmaku layer when `msg` should be boxed. Never throws, so B站's handler always runs. */
function boxTarget(engine: unknown, msg: unknown): Record<string, unknown> | undefined {
  try {
    if (!selfDanmakuBorder.value || !isRecord(engine) || !isRecord(engine.opts)) return undefined
    return isRecord(engine.danmaku) && isOwnEcho(engine.opts, msg) ? engine.danmaku : undefined
  } catch {
    return undefined
  }
}

/**
 * Give `layer` an `add` that boxes items while `boxing` is set. Installed at the first own echo and kept, since deleting
 * it again would drop B站's danmaku layer into V8's slow dictionary mode.
 */
function interceptAdds(layer: Record<string, unknown>): boolean {
  if (boxingLayers.has(layer)) return true
  const add = layer.add
  if (typeof add !== 'function') return false
  boxingLayers.add(layer)
  layer.add = function (this: unknown, ...args: unknown[]) {
    const item = args[0]
    if (!boxing || !isRecord(item)) return Reflect.apply(add, this, args)
    item.border = true
    item.borderColor = SELF_BORDER_COLOR
    stats.boxed++
    // Render at once like B站's own sends; the render queue drops its oldest items under heavy traffic.
    args[1] = true
    return Reflect.apply(add, this, args)
  }
  return true
}

/** Wrap `handleSocketMessage` so the items it adds for an own echo carry B站's self box. */
function patchEngine(engineNamespace: unknown): void {
  if (engineNamespace === undefined) return
  const engineClass = readPath(engineNamespace, 'default')
  const proto: unknown = typeof engineClass === 'function' ? engineClass.prototype : undefined
  const handleSocketMessage = readPath(proto, 'handleSocketMessage')
  engineIncompatible = typeof handleSocketMessage !== 'function'
  if (!isRecord(proto) || typeof handleSocketMessage !== 'function' || patchedPrototypes.has(proto)) return
  patchedPrototypes.add(proto)
  stats.patched = true
  proto.handleSocketMessage = function (this: unknown, ...args: unknown[]) {
    const layer = boxTarget(this, args[0])
    if (layer) layerIncompatible = !interceptAdds(layer)
    if (!layer || layerIncompatible) return Reflect.apply(handleSocketMessage, this, args)
    boxing = true
    try {
      return Reflect.apply(handleSocketMessage, this, args)
    } finally {
      boxing = false
    }
  }
}

/**
 * Box this viewer's danmaku on the video the way B站 boxes its own sends, drawn when the echo arrives. The engine loads late,
 * so it's patched while a DANMU_MSG is parsed, right before the engine handles that message.
 */
export function installSelfDanmakuBorder(): void {
  onLiveMessage('DANMU_MSG', () => {
    if (selfDanmakuBorder.value) patchEngine(unsafeWindow.LiveDanmakuEngine)
  })
}
