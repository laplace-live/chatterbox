import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import { isRecord, readPath } from './utils'

const SELF = 42
const PAGE_RND = 1_765_000_000

interface Added {
  item: Record<string, unknown>
  immediate: unknown
}

/** B站's danmaku layer keeps `add` on its prototype. */
class FakeLayer {
  added: Added[] = []
  add(item: Record<string, unknown>, immediate = false) {
    this.added.push({ item, immediate })
  }
}

/** The slice of B站's danmaku engine the hook relies on. */
class FakeEngine {
  opts: Record<string, unknown> = { userId: SELF, rnd: PAGE_RND }
  danmaku = new FakeLayer()
  handled = 0
  handleSocketMessage(msg: unknown) {
    this.handled++
    const info = readPath(msg, 'info')
    if (!Array.isArray(info)) return
    const audited = readPath(JSON.parse(String(readPath(info, '0', '15', 'extra') ?? '{}')), 'is_audited') === true
    const sender = readPath(info, '2', '0')
    // B站 drew its own sends already, so it drops their echo unless it went through review.
    if (!audited && String(sender) === String(this.opts.userId) && readPath(info, '0', '5') === this.opts.rnd) return
    this.danmaku.add({ uid: sender, text: info[1] })
  }
}

function danmu(uid: number, text: string, options: { rnd?: number; audited?: boolean; anonUid?: string } = {}) {
  const modeInfo = {
    extra: JSON.stringify({ is_audited: options.audited ?? false }),
    user: { anon: { anon_uid: options.anonUid ?? '' } },
  }
  const meta = [0, 1, 25, 0xffffff, 0, options.rnd ?? 1, 0, '', 0, 0, 0, '', 0, '{}', '{}', modeInfo]
  return { cmd: 'DANMU_MSG', info: [meta, text, [uid, 'name']] }
}

async function setup(options: { enabled?: boolean; anonUid?: string } = {}) {
  const enabled = signal(options.enabled ?? true)
  const listeners: (() => void)[] = []
  const Engine = class extends FakeEngine {}
  const page: Record<string, unknown> = {
    LiveDanmakuEngine: { default: Engine },
    BilibiliLive: { ANON_UID: options.anonUid },
  }
  const danmakuEngine = await loadWithMocks<typeof import('./danmaku-engine')>(
    new URL('./danmaku-engine.ts', import.meta.url),
    {
      $: { unsafeWindow: page },
      './live-messages': {
        onLiveMessage: (_cmd: string, listener: () => void) => {
          listeners.push(listener)
        },
      },
      './utils': { isRecord, readPath },
    }
  )
  const mod = await loadWithMocks<typeof import('./self-danmaku-border')>(
    new URL('./self-danmaku-border.ts', import.meta.url),
    {
      $: { unsafeWindow: page },
      './danmaku-engine': danmakuEngine,
      './store': { selfDanmakuBorder: enabled },
      './utils': { isRecord, readPath },
    }
  )
  mod.installSelfDanmakuBorder()
  const engine = new Engine()
  // Socket order: the tap's listeners run while the message is parsed, then the engine handles it.
  const deliver = (msg: unknown, target: { handleSocketMessage(msg: unknown): void } = engine) => {
    for (const listener of listeners) listener()
    target.handleSocketMessage(msg)
  }
  const borders = (target: FakeEngine = engine) => target.danmaku.added.map(({ item }) => item.border)
  return { ...mod, enabled, page, Engine, engine, deliver, borders }
}

describe('installSelfDanmakuBorder', () => {
  test("boxes this viewer's echoed danmaku like B站's own sends, rendered at once", async () => {
    const { engine, deliver, getSelfDanmakuBorderStats } = await setup()
    deliver(danmu(SELF, '好耶'))
    expect(engine.danmaku.added).toEqual([
      { item: { uid: SELF, text: '好耶', border: true, borderColor: 0x66ffff }, immediate: true },
    ])
    expect(getSelfDanmakuBorderStats()).toEqual({ enabled: true, patched: true, incompatible: false, boxed: 1 })
  })

  test("leaves other viewers' danmaku alone", async () => {
    const { engine, deliver } = await setup()
    deliver(danmu(7, '路过'))
    expect(engine.danmaku.added).toEqual([{ item: { uid: 7, text: '路过' }, immediate: false }])
  })

  test("leaves sends from B站's own input box to B站", async () => {
    const { engine, deliver, borders } = await setup()
    deliver(danmu(SELF, '原生', { rnd: PAGE_RND }))
    deliver(danmu(SELF, '审核后', { rnd: PAGE_RND, audited: true }))
    expect(engine.danmaku.added.map(({ item }) => item.text)).toEqual(['审核后'])
    expect(borders()).toEqual([undefined])
  })

  test("matches this viewer's anonymous id in anonymous rooms", async () => {
    const { deliver, borders } = await setup({ anonUid: 'anon-1' })
    deliver(danmu(0, '自己', { anonUid: 'anon-1' }))
    deliver(danmu(0, '别人', { anonUid: 'anon-2' }))
    expect(borders()).toEqual([true, undefined])
  })

  test('never matches masked senders while logged out', async () => {
    const { engine, deliver, borders } = await setup()
    engine.opts.userId = 0
    deliver(danmu(0, '未登录'))
    expect(borders()).toEqual([undefined])
  })

  test('stays out of the engine until enabled, then follows the setting without a reload', async () => {
    const { Engine, enabled, deliver, borders } = await setup({ enabled: false })
    deliver(danmu(SELF, 'a'))
    expect(Object.hasOwn(Engine.prototype, 'handleSocketMessage')).toBe(false)
    enabled.value = true
    deliver(danmu(SELF, 'b'))
    enabled.value = false
    deliver(danmu(SELF, 'c'))
    expect(borders()).toEqual([undefined, true, undefined])
  })

  test('leaves the layer alone until the first own echo, then keeps one add that boxes only own echoes', async () => {
    const { engine, deliver, borders } = await setup()
    deliver(danmu(7, 'a'))
    expect(Object.hasOwn(engine.danmaku, 'add')).toBe(false)
    deliver(danmu(SELF, 'b'))
    const installed = engine.danmaku.add
    deliver(danmu(7, 'c'))
    deliver(danmu(SELF, 'd'))
    expect(engine.danmaku.add).toBe(installed)
    expect(borders()).toEqual([undefined, true, undefined, true])
    expect(engine.danmaku.added.map(({ immediate }) => immediate)).toEqual([false, true, false, true])
  })

  test("stops boxing after B站's handler throws mid-echo, and wraps a layer's own add", async () => {
    const { engine, deliver, borders } = await setup()
    engine.danmaku = new (class extends FakeLayer {
      add(item: Record<string, unknown>, immediate = false) {
        super.add(item, immediate)
        if (item.text === 'boom') throw new Error('boom')
      }
    })()
    expect(() => deliver(danmu(SELF, 'boom'))).toThrow('boom')
    deliver(danmu(7, 'after'))
    expect(borders()).toEqual([true, undefined])

    const layer = new FakeLayer()
    layer.add = (item: Record<string, unknown>, immediate = false) => {
      layer.added.push({ item, immediate })
    }
    engine.danmaku = layer
    deliver(danmu(SELF, 'own'))
    expect(layer.added).toEqual([
      { item: { uid: SELF, text: 'own', border: true, borderColor: 0x66ffff }, immediate: true },
    ])
  })

  test('patches each engine build once, a reloaded one included', async () => {
    const { Engine, page, deliver, borders } = await setup()
    deliver(danmu(SELF, 'a'))
    const wrapped = Engine.prototype.handleSocketMessage
    deliver(danmu(SELF, 'b'))
    expect(Engine.prototype.handleSocketMessage).toBe(wrapped)
    expect(borders()).toEqual([true, true])

    const Reloaded = class extends FakeEngine {}
    page.LiveDanmakuEngine = { default: Reloaded }
    const reloaded = new Reloaded()
    deliver(danmu(SELF, 'c'), reloaded)
    expect(borders(reloaded)).toEqual([true])
  })

  test('reports an engine it cannot wrap and hands odd messages straight to B站', async () => {
    const { page, engine, deliver, getSelfDanmakuBorderStats } = await setup()
    page.LiveDanmakuEngine = { default: class {} }
    deliver(danmu(SELF, 'a'))
    expect(getSelfDanmakuBorderStats()).toMatchObject({ patched: false, incompatible: true })

    page.LiveDanmakuEngine = { default: engine.constructor }
    for (const msg of [null, { cmd: 'DANMU_MSG', info: 'x' }, { cmd: 'DANMU_MSG', info: [null, 'y', null] }])
      deliver(msg)
    expect(getSelfDanmakuBorderStats()).toMatchObject({ patched: true, incompatible: false, boxed: 0 })
    expect(engine.handled).toBe(4)
  })

  test('reports a danmaku layer it cannot box, until one it can box takes an own echo', async () => {
    const { page, Engine, engine, deliver, borders, getSelfDanmakuBorderStats } = await setup()
    // As if B站 renamed the layer's `add`.
    class RenamedAddLayer {
      appended: unknown[] = []
      append(item: unknown) {
        this.appended.push(item)
      }
    }
    class RenamedAddEngine {
      opts: Record<string, unknown> = { userId: SELF, rnd: PAGE_RND }
      danmaku = new RenamedAddLayer()
      handleSocketMessage(msg: unknown) {
        this.danmaku.append({ text: readPath(msg, 'info', '1') })
      }
    }
    page.LiveDanmakuEngine = { default: RenamedAddEngine }
    const renamed = new RenamedAddEngine()
    deliver(danmu(SELF, 'a'), renamed)
    expect(renamed.danmaku.appended).toEqual([{ text: 'a' }])
    expect(getSelfDanmakuBorderStats()).toMatchObject({ patched: true, incompatible: true, boxed: 0 })

    page.LiveDanmakuEngine = { default: Engine }
    deliver(danmu(SELF, 'b'))
    expect(borders(engine)).toEqual([true])
    expect(getSelfDanmakuBorderStats()).toMatchObject({ incompatible: false, boxed: 1 })
  })
})
