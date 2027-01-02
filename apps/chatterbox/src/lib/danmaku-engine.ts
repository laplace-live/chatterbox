import type { Signal } from '@preact/signals'

import { unsafeWindow } from '$'
import { onLiveMessage } from './live-messages'
import { isRecord, readPath } from './utils'

// B站 page global; narrowed where read.
declare global {
  interface Window {
    LiveDanmakuEngine?: unknown
  }
}

/** Replaces the engine's handling of one socket message; calls `handle` to run B站's own and returns its result. */
type AroundMessage = (engine: unknown, msg: unknown, handle: () => unknown) => unknown

/** A wrap of `handleSocketMessage` on B站's video danmaku engine, for a feature that `enabled` switches. */
export function createEngineHook(enabled: Signal<boolean>, around: AroundMessage) {
  const patchedPrototypes = new WeakSet<object>()
  const status = {
    patched: false,
    /** The engine lacks `handleSocketMessage`. */
    incompatible: false,
  }

  function patch(): void {
    const engineNamespace = unsafeWindow.LiveDanmakuEngine
    if (engineNamespace === undefined) return
    const engineClass = readPath(engineNamespace, 'default')
    const proto: unknown = typeof engineClass === 'function' ? engineClass.prototype : undefined
    const handleSocketMessage = readPath(proto, 'handleSocketMessage')
    status.incompatible = typeof handleSocketMessage !== 'function'
    if (!isRecord(proto) || typeof handleSocketMessage !== 'function' || patchedPrototypes.has(proto)) return
    patchedPrototypes.add(proto)
    status.patched = true
    proto.handleSocketMessage = function (this: unknown, ...args: unknown[]) {
      const handle = () => Reflect.apply(handleSocketMessage, this, args)
      return enabled.value ? around(this, args[0], handle) : handle()
    }
  }

  /** The engine loads late and may be reloaded, so patch as each DANMU_MSG is parsed, right before the engine handles it. */
  function install(): void {
    onLiveMessage('DANMU_MSG', () => {
      if (enabled.value) patch()
    })
  }

  return { status, install }
}
