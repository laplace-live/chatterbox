import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithMocks } from '../testing/load-with-mocks'
import { DEFAULT_DANMAKU_USERNAME_FORMAT } from './const'
import { isRecord, readPath } from './utils'

/** Just enough of an element to hold a label. */
class FakeElement {
  children: (FakeElement | string)[] = []
  style = {
    color: '',
    fontSize: '',
    width: '10px',
    overflow: 'hidden',
    getPropertyValue: (name: string) => this.variables[name] ?? '',
    removeProperty: (name: string) => {
      delete this.variables[name]
    },
  }
  /** What B站 sets on live text it can size by character count. */
  variables: Record<string, string> = {
    '--display': 'none',
    '--fontSize': '20px',
    '--fontWeight': 'bold',
    '--fontFamily': 'SimHei, Arial',
  }
  layouts = 0
  get childNodes(): { textContent: string }[] {
    return this.children.map(child => (typeof child === 'string' ? { textContent: child } : child))
  }
  append(...nodes: (FakeElement | string)[]) {
    this.children.push(...nodes)
  }
  prepend(...nodes: (FakeElement | string)[]) {
    this.children.unshift(...nodes)
  }
  get textContent(): string {
    return this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join('')
  }
  set textContent(value: string) {
    this.children = [value]
  }
  getBoundingClientRect() {
    this.layouts++
    return { width: this.textContent.length * 10, height: 20 }
  }
  /** Style of the element holding exactly `content`. */
  styleOf(content: string): FakeElement['style'] | undefined {
    for (const child of this.children) {
      if (typeof child === 'string') continue
      if (child.children.length === 1 && child.children[0] === content) return child.style
      const nested = child.styleOf(content)
      if (nested) return nested
    }
  }
}

/** A character is half its font size wide, or all of it in Arial. */
class FakeOffscreenCanvas {
  font = ''
  getContext() {
    return this
  }
  measureText(content: string) {
    const [, size, family] = /^bold ([\d.]+)px (SimHei, Arial|Arial)$/.exec(this.font) ?? []
    return { width: content.length * Number(size) * (family === 'Arial' ? 1 : 0.5) }
  }
}

/** One danmaku on the video; `getSize` counts only B站's own text, like the engine's character table. */
class FakeRender {
  element = new FakeElement()
  constructor(readonly textData: Record<string, unknown>) {
    this.element.append(String(textData.text))
    Object.assign(this.element.variables, textData.variables)
  }
  getSize() {
    return { width: String(this.textData.text).length * 10, height: 18 }
  }
}

class FakeManager {
  rendered: FakeRender[] = []
  buildRender(textData: Record<string, unknown>) {
    const render = new FakeRender(textData)
    this.rendered.push(render)
    return render
  }
}

class FakeEngine {
  danmaku: { core: { manager: FakeManager } | null } = { core: { manager: new FakeManager() } }
  handleSocketMessage(msg: Record<string, unknown>) {
    this.danmaku.core?.manager.buildRender(msg)
    return 'handled'
  }
}

const GUARD = { base: { name: '小明', name_color_str: '#00D1F1' } }
const MEDAL = { name: '酷萨', level: 26, v2_medal_color_level: '#3FB4F6E6' }

function danmaku(text: string, overrides: Record<string, unknown> = {}) {
  return { text, uname: '小明', mode: 1, rawMode: 1, modeInfo: { user: { ...GUARD, medal: MEDAL } }, ...overrides }
}

async function setup(options: { enabled?: boolean; format?: string; offscreenCanvas?: boolean } = {}) {
  const enabled = signal(options.enabled ?? true)
  const format = signal(options.format ?? DEFAULT_DANMAKU_USERNAME_FORMAT)
  const listeners: (() => void)[] = []
  const Engine = class extends FakeEngine {}
  const page: Record<string, unknown> = { LiveDanmakuEngine: { default: Engine } }
  const utils = { isRecord, readPath }
  const danmakuEngine = await loadWithMocks<typeof import('./danmaku-engine')>(
    new URL('./danmaku-engine.ts', import.meta.url),
    {
      $: { unsafeWindow: page },
      './live-messages': {
        onLiveMessage: (_cmd: string, listener: () => void) => {
          listeners.push(listener)
        },
      },
      './utils': utils,
    }
  )
  const mod = await loadWithMocks<typeof import('./danmaku-username')>(
    new URL('./danmaku-username.ts', import.meta.url),
    {
      './const': { DEFAULT_DANMAKU_USERNAME_FORMAT },
      './danmaku-engine': danmakuEngine,
      './store': { danmakuUsernameEnabled: enabled, danmakuUsernameFormat: format },
      './utils': utils,
    },
    {
      HTMLElement: FakeElement,
      OffscreenCanvas: options.offscreenCanvas === false ? undefined : FakeOffscreenCanvas,
      document: { createElement: () => new FakeElement() },
    }
  )
  mod.installDanmakuUsername()
  const engine = new Engine()
  // Socket order: the tap's listeners run while the message is parsed, then the engine handles it.
  const deliver = (
    msg: Record<string, unknown>,
    target: { handleSocketMessage(msg: Record<string, unknown>): unknown } = engine
  ) => {
    for (const listener of listeners) listener()
    return target.handleSocketMessage(msg)
  }
  const rendered = () => engine.danmaku.core?.manager.rendered ?? []
  const texts = () => rendered().map(({ element }) => element.textContent)
  return { ...mod, enabled, format, page, Engine, engine, deliver, rendered, texts }
}

describe('splitDanmakuFormat', async () => {
  const { splitDanmakuFormat } = await setup()
  const full = { username: '小明', level: '26', medal: '酷萨' }
  const noMedal = { ...full, level: '', medal: '' }

  test('splits around the content', () => {
    expect(splitDanmakuFormat('{level} {username}: {content}', full)).toEqual(['{level} {username}: ', ''])
    expect(splitDanmakuFormat('{content} —— {username}', full)).toEqual(['', ' —— {username}'])
    expect(splitDanmakuFormat('{username}: ', full)).toEqual(['{username}:', ''])
  })

  test('drops what a sender without a medal lacks, with its space and empty brackets', () => {
    for (const format of [
      '{level} {username}: {content}',
      '{username} {level}: {content}',
      '[{medal} {level}] {username}: {content}',
      '【{medal}{level}】{username}: {content}',
    ]) {
      expect(splitDanmakuFormat(format, noMedal)).toEqual(['{username}: ', ''])
    }
  })

  test('keeps the separator after a field or brackets the sender lacks', () => {
    for (const format of [
      '{username}{level} {content}',
      '{username}[{level}] {content}',
      '{username} [{medal}] {content}',
    ]) {
      expect(splitDanmakuFormat(format, noMedal)).toEqual(['{username} ', ''])
    }
    for (const format of [
      '{username}: {medal}{level} {content}',
      '{username} [{medal}{level}]: {content}',
      '[{medal}] [{level}] {username}: {content}',
    ]) {
      expect(splitDanmakuFormat(format, noMedal)).toEqual(['{username}: ', ''])
    }
    expect(splitDanmakuFormat('{content}（{medal} {level} {username}）', noMedal)).toEqual(['', '（{username}）'])
  })

  test('falls back to the default when blank, and keeps unknown fields as typed', () => {
    expect(splitDanmakuFormat('  ', full)).toEqual(['{level} {username}: ', ''])
    expect(splitDanmakuFormat('{uid} {username}: {content}', full)).toEqual(['{uid} {username}: ', ''])
  })
})

describe('installDanmakuUsername', () => {
  test("puts the medal level and username first, in B站's medal and 大航海 colors", async () => {
    const { deliver, rendered, texts, getDanmakuUsernameStats } = await setup()
    expect(deliver(danmaku('好耶'))).toBe('handled')
    expect(texts()).toEqual(['26 小明: 好耶'])
    const [{ element }] = rendered()
    expect(element.styleOf('小明')?.color).toBe('#00D1F1')
    expect(element.styleOf('26')?.color).toBe('#3FB4F6E6')
    expect(getDanmakuUsernameStats()).toEqual({ enabled: true, patched: true, incompatible: false, labelled: 1 })
  })

  test('shows just `username: content` without a medal, and follows a custom format at once', async () => {
    const { deliver, format, texts } = await setup()
    deliver(danmaku('a', { modeInfo: { user: null } }))
    format.value = '{content}（{medal}{level} {username}）'
    deliver(danmaku('b'))
    format.value = '{content}'
    deliver(danmaku('c'))
    expect(texts()).toEqual(['小明: a', 'b（酷萨26 小明）', 'c'])
  })

  test('adds the label to the size B站 counts by character, without a page layout', async () => {
    const { deliver, rendered } = await setup({ format: '{level} {username}: {content}~' })
    deliver(danmaku('好耶'))
    const [render] = rendered()
    // B站's own 20 for 好耶, 2 × 7.5 for the smaller level, then 10 for each of ` 小明: ` and `~`.
    expect(render.getSize()).toEqual({ width: 20 + 15 + 50 + 10, height: 18 })
    expect(render.element.layouts).toBe(0)
    expect(render.element.variables['--display']).toBe('none')
    deliver(danmaku('好耶', { variables: { '--fontFamily': 'Arial' } }))
    expect(rendered()[1].getSize().width).toBe(20 + 30 + 100 + 20)
  })

  test('measures on the page what B站 cannot count, or when its font is unknown', async () => {
    const { deliver, rendered } = await setup()
    for (const missing of ['--display', '--fontSize']) {
      deliver(danmaku('好耶', { variables: { [missing]: '' } }))
      const render = rendered().at(-1)
      expect(render?.getSize()).toEqual({ width: '26 小明: 好耶'.length * 10, height: 20 })
      expect(render?.element.variables['--display']).toBeUndefined()
      expect(render?.element.style).toMatchObject({ width: 'auto', overflow: 'visible' })
    }
  })

  test('still loads in a browser without OffscreenCanvas, measuring on the page', async () => {
    const { deliver, rendered } = await setup({ offscreenCanvas: false })
    deliver(danmaku('好耶'))
    expect(rendered()[0].getSize()).toEqual({ width: '26 小明: 好耶'.length * 10, height: 20 })
  })

  test('inserts names and formats as text, never as markup', async () => {
    const { deliver, rendered } = await setup({ format: '<b>{username}: {content}' })
    deliver(danmaku('x', { uname: '<img src=x>{level}' }))
    const [label] = rendered()[0].element.children
    expect(label instanceof FakeElement && label.children[0]).toBe('<b>')
    expect(rendered()[0].element.textContent).toBe('<b><img src=x>{level}: x')
  })

  test("names a send from B站's own input box, which carries no uname", async () => {
    const { deliver, texts } = await setup()
    deliver(danmaku('原生', { uname: '' }))
    expect(texts()).toEqual(['26 小明: 原生'])
  })

  test('labels emotes but leaves activity effects and nameless danmaku alone', async () => {
    const { deliver, texts } = await setup()
    deliver(danmaku('表情', { mode: 2014 }))
    deliver(danmaku('烟花', { mode: 2003, rawMode: 2003 }))
    deliver(danmaku('火星', { mode: 2017 }))
    deliver(danmaku('无名', { uname: '', modeInfo: null }))
    expect(texts()).toEqual(['26 小明: 表情', '烟花', '火星', '无名'])
  })

  test('stays out of the engine until enabled, then follows the setting without a reload', async () => {
    const { Engine, enabled, deliver, texts } = await setup({ enabled: false })
    deliver(danmaku('a'))
    expect(Object.hasOwn(Engine.prototype, 'handleSocketMessage')).toBe(false)
    enabled.value = true
    deliver(danmaku('b'))
    enabled.value = false
    deliver(danmaku('c'))
    expect(texts()).toEqual(['a', '26 小明: b', 'c'])
  })

  test('waits for the renderer, wraps it once, and reports one it cannot wrap', async () => {
    const { page, engine, deliver, texts, getDanmakuUsernameStats } = await setup()
    const { core } = engine.danmaku
    engine.danmaku.core = null
    deliver(danmaku('早'))
    expect(getDanmakuUsernameStats()).toMatchObject({ patched: false, incompatible: false })

    engine.danmaku.core = core
    deliver(danmaku('a'))
    deliver(danmaku('b'))
    expect(texts()).toEqual(['26 小明: a', '26 小明: b'])

    class RenamedRendererEngine {
      danmaku = { core: { manager: {} } }
      handleSocketMessage() {
        return 'handled'
      }
    }
    page.LiveDanmakuEngine = { default: RenamedRendererEngine }
    expect(deliver(danmaku('c'), new RenamedRendererEngine())).toBe('handled')
    expect(getDanmakuUsernameStats()).toMatchObject({ patched: true, incompatible: true })
  })
})
