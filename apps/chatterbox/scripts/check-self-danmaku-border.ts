/**
 * Prod check for 为自己发送的弹幕显示边框 and 在视频弹幕上显示用户名: feeds B站's engine own, other and native test danmaku while
 * logged out; nothing posts.
 * Usage: bun run check:self-danmaku-border [--room <id>] [--dist <path|url>] [--chrome <path>] [--out <dir>] [--headful]
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { isHttpUrl, isRecord, readPath } from '../src/lib/utils'

const APP_ROOT = join(import.meta.dir, '..')
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36'
/** How the default format names the test sender, a 舰长 with a level 21 medal. */
const SENDER_NAME = 'LCB观众'
const SENDER_LABEL = `21 ${SENDER_NAME}: `
/** Stands in for the logged-in viewer's uid on B站's engine. */
const FAKE_UID = 900_000_000_115
const ROOM_TIMEOUT_MS = 60_000
const CDP_TIMEOUT_MS = 30_000
const MAX_ROOMS = 3
/** 虚拟主播 rooms by viewer count, busy enough that live danmaku arrive within seconds. */
const ROOM_LIST_URL =
  'https://api.live.bilibili.com/room/v3/area/getRoomList?parent_area_id=9&area_id=0&sort_type=online&page=1&page_size=10'

const { values: args } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    room: { type: 'string' },
    dist: { type: 'string', default: join(APP_ROOT, 'dist/laplace-chatterbox.user.js') },
    chrome: { type: 'string' },
    out: { type: 'string' },
    headful: { type: 'boolean', default: false },
  },
})

/** Runs in the page before B站's scripts; self-contained because it ships as `toString()` source. */
function pageAgent(): void {
  if (location.hostname !== 'live.bilibili.com') return
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
  let engineNamespace: unknown
  let engine: Record<string, unknown> | undefined
  let originalHandler: unknown
  let template: unknown
  let danmakuAfterEngine = 0
  const hooked = new WeakSet<object>()

  // Keep the latest real DANMU_MSG as a template; chatterbox's tap wraps this one later, like any other JSON.parse.
  const nativeParse = JSON.parse
  JSON.parse = function (this: unknown, ...jsonArgs: Parameters<JSON['parse']>) {
    const value = Reflect.apply(nativeParse, this, jsonArgs)
    const info =
      isObject(value) && typeof value.cmd === 'string' && value.cmd.startsWith('DANMU_MSG') ? value.info : null
    if (Array.isArray(info) && !String(info[1]).startsWith('LCB-')) {
      template = value
      if (engineNamespace !== undefined) danmakuAfterEngine++
    }
    return value
  }

  const prototypeOf = (namespace: unknown): Record<string, unknown> | undefined => {
    const engineClass = isObject(namespace) ? namespace.default : undefined
    const proto: unknown = typeof engineClass === 'function' ? engineClass.prototype : undefined
    return isObject(proto) ? proto : undefined
  }

  // Catch the engine instance through methods B站 calls while setting it up, leaving `handleSocketMessage` to chatterbox.
  const hookEngine = (namespace: unknown) => {
    const proto = prototypeOf(namespace)
    if (!proto || hooked.has(proto)) return
    hooked.add(proto)
    originalHandler = proto.handleSocketMessage
    for (const name of ['set', 'visible', 'resize', 'clear']) {
      const method = proto[name]
      if (typeof method !== 'function') continue
      proto[name] = function (this: unknown, ...methodArgs: unknown[]) {
        if (isObject(this)) engine = this
        return Reflect.apply(method, this, methodArgs)
      }
    }
  }
  Object.defineProperty(window, 'LiveDanmakuEngine', {
    configurable: true,
    enumerable: true,
    get: () => engineNamespace,
    set: (value: unknown) => {
      engineNamespace = value
      hookEngine(value)
    },
  })

  const probe = () => {
    const proto = prototypeOf(engineNamespace)
    const current = engine
    const layer = current?.danmaku
    const opts = current?.opts
    return {
      engineLoaded: proto !== undefined,
      engineCaptured: current !== undefined,
      patched:
        proto !== undefined && typeof originalHandler === 'function' && proto.handleSocketMessage !== originalHandler,
      layerAdd: isObject(layer) && typeof layer.add === 'function',
      opts: isObject(opts) && 'userId' in opts && 'rnd' in opts,
      template: template !== undefined,
      danmakuAfterEngine,
      engineSrc: document.querySelector<HTMLScriptElement>('script[src*="/live-pkg/danmaku/"]')?.src ?? null,
    }
  }

  const inject = (nonce: string, fakeUid: number, senderName: string) => {
    const current = engine
    const opts = current?.opts
    if (!current || !isObject(opts) || template === undefined)
      return { error: 'no engine instance or live danmaku yet' }
    opts.userId = fakeUid
    const filter = { isBlocked: () => false, emitDanmaku: () => {}, toRender: () => {} }
    const deliver = (text: string, uid: number): boolean => {
      const msg: unknown = structuredClone(template)
      const info = isObject(msg) ? msg.info : undefined
      const meta: unknown = Array.isArray(info) ? info[0] : undefined
      const sender: unknown = Array.isArray(info) ? info[2] : undefined
      const modeInfo: unknown = Array.isArray(meta) ? meta[15] : undefined
      const handler = current.handleSocketMessage
      if (!isObject(msg) || !Array.isArray(info) || !Array.isArray(meta) || !Array.isArray(sender)) return false
      if (!isObject(modeInfo) || typeof handler !== 'function') return false
      // A plain scrolling text danmaku with another `rnd` than the page's, like a chatterbox send.
      msg.cmd = 'DANMU_MSG'
      info[1] = text
      sender[0] = uid
      sender[1] = senderName
      meta[1] = 1
      meta[5] = Number(opts.rnd) + 1
      meta[12] = 0
      modeInfo.mode = 0
      modeInfo.user = {
        base: { name: senderName, name_color_str: '#00D1F1' },
        medal: { name: '测试', level: 21, v2_medal_color_level: '#3FB4F6E6' },
      }
      let extra: unknown
      try {
        extra = JSON.parse(String(modeInfo.extra))
      } catch {
        extra = {}
      }
      modeInfo.extra = JSON.stringify({
        ...(isObject(extra) ? extra : {}),
        content: text,
        id_str: `${text}-id`,
        mode: 0,
        emoticon_unique: '',
        dm_type: 0,
        is_audited: false,
        reply_type_enum: 0,
      })
      // Parsed like a socket frame, so chatterbox's tap sees it before the engine does.
      Reflect.apply(handler, current, [JSON.parse(JSON.stringify(msg)), filter])
      return true
    }
    const texts = { own: `LCB-OWN-${nonce}`, other: `LCB-OTHER-${nonce}`, native: `LCB-NATIVE-${nonce}` }
    const delivered = deliver(texts.own, fakeUid) && deliver(texts.other, fakeUid + 1)
    const userSend = current.userSendDanmaku
    if (typeof userSend === 'function') Reflect.apply(userSend, current, [{ msg: texts.native }])
    return { texts, delivered }
  }

  const boxes = (texts: string[]) => {
    const root = document.querySelector('#live-player') ?? document.body
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('*'))
    return texts.map(text => {
      const deepest = nodes.filter(node => node.textContent?.includes(text)).at(-1)
      if (!deepest) return { found: false, boxed: false, border: '', right: 0, shown: '' }
      // With an icon beside it, the text sits in its own wrapper amid template whitespace.
      const shown = (deepest.closest('.bili-danmaku-x-dm') ?? deepest).textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const right = deepest.getBoundingClientRect().right
      // The box may sit on a wrapper of the text node.
      for (let el: HTMLElement | null = deepest; el && el !== root; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.borderTopStyle === 'none' || Number.parseFloat(style.borderTopWidth) === 0) continue
        const border = `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`
        return { found: true, boxed: true, border, right, shown }
      }
      return { found: true, boxed: false, border: '', right, shown }
    })
  }

  const playerRight = () => (document.querySelector('#live-player') ?? document.body).getBoundingClientRect().right

  Reflect.set(window, '__chatterboxProdCheck', { probe, inject, boxes, playerRight })
}

/** The userscript manager's APIs over an in-page store; every cross-origin request is refused. */
function gmShim(settings: Record<string, unknown>, version: string): void {
  if (location.hostname !== 'live.bilibili.com') return
  const store = new Map(Object.entries(settings))
  const api: Record<string, unknown> = {
    unsafeWindow: window,
    GM_info: { script: { version } },
    GM_getValue: (key: string, fallback?: unknown) => (store.has(key) ? store.get(key) : fallback),
    GM_setValue: (key: string, value: unknown) => store.set(key, value),
    GM_deleteValue: (key: string) => store.delete(key),
    GM_listValues: () => [...store.keys()],
    GM_addValueChangeListener: () => 0,
    GM_removeValueChangeListener: () => {},
    GM_xmlhttpRequest: (details: unknown) => {
      const onerror = typeof details === 'object' && details !== null ? Reflect.get(details, 'onerror') : undefined
      setTimeout(() => {
        if (typeof onerror === 'function') onerror({ error: 'refused by the prod check' })
      })
      return { abort: () => {} }
    },
  }
  for (const [name, value] of Object.entries(api)) Reflect.set(window, name, value)
}

type Listener = (params: unknown, sessionId: unknown) => void

/** Just enough of the DevTools protocol: commands, results and events over one browser socket. */
class Cdp {
  #ws: WebSocket
  #nextId = 1
  #pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
  #listeners = new Map<string, Listener[]>()

  constructor(ws: WebSocket) {
    this.#ws = ws
    ws.addEventListener('message', event => this.#receive(String(event.data)))
    ws.addEventListener('close', () => {
      for (const pending of this.#pending.values()) pending.reject(new Error('DevTools socket closed'))
      this.#pending.clear()
    })
  }

  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', () => reject(new Error(`Could not connect to ${url}`)), { once: true })
    })
    return new Cdp(ws)
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    const id = this.#nextId++
    let timer: ReturnType<typeof setTimeout> | undefined
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, CDP_TIMEOUT_MS)
      this.#ws.send(JSON.stringify({ id, method, params, sessionId }))
    }).finally(() => clearTimeout(timer))
  }

  on(method: string, listener: Listener): void {
    this.#listeners.set(method, [...(this.#listeners.get(method) ?? []), listener])
  }

  close(): void {
    this.#ws.close()
  }

  #receive(data: string): void {
    const msg: unknown = JSON.parse(data)
    if (!isRecord(msg)) return
    const pending = typeof msg.id === 'number' ? this.#pending.get(msg.id) : undefined
    if (pending && typeof msg.id === 'number') {
      this.#pending.delete(msg.id)
      if (isRecord(msg.error)) pending.reject(new Error(`${String(msg.error.message)} (${String(msg.error.code)})`))
      else pending.resolve(msg.result)
    } else if (typeof msg.method === 'string') {
      for (const listener of this.#listeners.get(msg.method) ?? []) listener(msg.params, msg.sessionId)
    }
  }
}

const flag = (value: unknown, key: string) => readPath(value, key) === true

function findChrome(): string {
  if (args.chrome) {
    if (!existsSync(args.chrome)) throw new Error(`--chrome ${args.chrome} doesn't exist`)
    return args.chrome
  }
  // Prefer Playwright's Chrome for Testing builds, newest first.
  const patterns = [
    'chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chromium-*/chrome-linux*/chrome',
  ]
  const testingBuilds = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]
    .filter(dir => existsSync(dir))
    .flatMap(cwd => patterns.flatMap(pattern => Array.from(new Bun.Glob(pattern).scanSync({ cwd, absolute: true }))))
    .sort((a, b) => buildNumber(b) - buildNumber(a))
  const candidates = [
    process.env.CHROME_PATH,
    ...testingBuilds,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    Bun.which('google-chrome'),
    Bun.which('chromium'),
    Bun.which('chromium-browser'),
  ]
  const found = candidates.find(path => path && existsSync(path))
  if (!found) throw new Error('No Chrome found; pass --chrome <path> or set CHROME_PATH')
  return found
}

function buildNumber(path: string): number {
  return Number(/chromium-(\d+)/.exec(path)?.[1] ?? 0)
}

async function launchChrome(executable: string): Promise<{ cdp: Cdp; close: () => Promise<void> }> {
  const profile = await mkdtemp(join(tmpdir(), 'chatterbox-prod-check-'))
  const proc = Bun.spawn(
    [
      executable,
      ...(args.headful ? [] : ['--headless=new']),
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1600,1000',
      `--user-agent=${UA}`,
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' }
  )
  const close = async () => {
    proc.kill()
    await proc.exited
    await rm(profile, { recursive: true, force: true })
  }
  try {
    const portFile = join(profile, 'DevToolsActivePort')
    let lines: string[] = []
    for (let tries = 0; lines.length < 2 && tries < 150; tries++) {
      await Bun.sleep(100)
      if (existsSync(portFile)) lines = (await readFile(portFile, 'utf8')).trim().split('\n')
    }
    if (lines.length < 2) throw new Error(`${executable} never opened a DevTools port`)
    return { cdp: await Cdp.connect(`ws://127.0.0.1:${lines[0]}${lines[1]}`), close }
  } catch (error) {
    await close()
    throw error
  }
}

interface Room {
  id: number
  label: string
}

async function pickRooms(): Promise<Room[]> {
  if (args.room) return [{ id: Number(args.room), label: args.room }]
  const response = await fetch(ROOM_LIST_URL, {
    headers: { 'User-Agent': UA, Referer: 'https://live.bilibili.com/' },
    signal: AbortSignal.timeout(15_000),
  })
  const list: unknown = readPath(await response.json(), 'data', 'list')
  if (!Array.isArray(list)) throw new Error(`Unexpected room list from ${ROOM_LIST_URL}`)
  const entries: unknown[] = list
  const rooms: Room[] = []
  for (const entry of entries) {
    const id = readPath(entry, 'roomid')
    const label = `${id} ${String(readPath(entry, 'uname'))}, ${String(readPath(entry, 'online'))} 人气`
    if (typeof id === 'number') rooms.push({ id, label })
  }
  return rooms.slice(0, MAX_ROOMS)
}

async function loadDist(source: string): Promise<{ code: string; version: string }> {
  let code: string
  if (isHttpUrl(source)) {
    code = await (await fetch(source, { signal: AbortSignal.timeout(30_000) })).text()
  } else {
    const path = resolve(source)
    if (!existsSync(path)) throw new Error(`No build at ${path}; run \`bun run build\` first`)
    code = await readFile(path, 'utf8')
  }
  if (!code.includes('danmakuUsernameEnabled')) throw new Error(`${source} predates 在视频弹幕上显示用户名`)
  return { code, version: /^\/\/ @version\s+(\S+)/m.exec(code)?.[1] ?? 'unknown' }
}

async function engineBanner(src: unknown): Promise<string> {
  if (typeof src !== 'string') return 'unknown'
  try {
    const head = await (
      await fetch(src, { headers: { Range: 'bytes=0-299' }, signal: AbortSignal.timeout(10_000) })
    ).text()
    return /@preserve\s+(.+?)\s*\*\//.exec(head)?.[1] ?? src
  } catch {
    return src
  }
}

interface Outcome {
  /** `skip` means this room couldn't tell either way; another room is tried. */
  status: 'pass' | 'fail' | 'skip'
  lines: string[]
}

async function checkRoom(cdp: Cdp, room: Room, sources: string[], outDir: string): Promise<Outcome> {
  const targetId = readPath(await cdp.send('Target.createTarget', { url: 'about:blank' }), 'targetId')
  const sessionId = readPath(await cdp.send('Target.attachToTarget', { targetId, flatten: true }), 'sessionId')
  if (typeof targetId !== 'string' || typeof sessionId !== 'string') throw new Error('Could not open a tab')
  const send = (method: string, params: Record<string, unknown> = {}) => cdp.send(method, params, sessionId)
  // Undefined while the page navigates or when the expression throws.
  const evaluate = async (expression: string): Promise<unknown> => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true }).catch(() => undefined)
    return readPath(result, 'exceptionDetails') === undefined ? readPath(result, 'result', 'value') : undefined
  }
  const chatterboxErrors: string[] = []
  cdp.on('Runtime.consoleAPICalled', (params, from) => {
    const values = readPath(params, 'args')
    const text = Array.isArray(values) ? values.map(arg => String(readPath(arg, 'value') ?? '')).join(' ') : ''
    if (from === sessionId && readPath(params, 'type') === 'error' && text.includes('LAPLACE'))
      chatterboxErrors.push(text)
  })
  const lines: string[] = []
  const done = (status: Outcome['status'], line: string): Outcome => {
    lines.push(line, ...chatterboxErrors.slice(0, 5).map(error => `  chatterbox: ${error.slice(0, 200)}`))
    return { status, lines }
  }

  try {
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Network.setBlockedURLs', { urls: ['*api.live.bilibili.com/msg/send*'] })
    for (const source of sources) await send('Page.addScriptToEvaluateOnNewDocument', { source })
    await send('Page.navigate', { url: `https://live.bilibili.com/${room.id}` })

    let probe: unknown
    const deadline = Date.now() + ROOM_TIMEOUT_MS
    while (Date.now() < deadline) {
      await Bun.sleep(1000)
      probe = await evaluate('window.__chatterboxProdCheck?.probe()')
      const liveTraffic = flag(probe, 'patched') || Number(readPath(probe, 'danmakuAfterEngine')) > 0
      if (flag(probe, 'engineCaptured') && flag(probe, 'template') && liveTraffic) break
    }
    if (probe === undefined) {
      const host = await evaluate('location.hostname')
      if (host !== 'live.bilibili.com') return done('skip', `! the room left live.bilibili.com (${String(host)})`)
      return done('fail', "✗ the check's own page scripts never ran in the tab")
    }
    lines.push(`  engine: ${await engineBanner(readPath(probe, 'engineSrc'))}`)
    if (!flag(probe, 'engineLoaded')) return done('skip', '! B站 never loaded window.LiveDanmakuEngine here')
    if (!flag(probe, 'engineCaptured')) return done('skip', '! the engine loaded but never started')
    if (!flag(probe, 'template'))
      return done('skip', '! no live danmaku arrived (quiet room, or a captcha holds the socket)')
    if (!flag(probe, 'patched')) {
      const seen = Number(readPath(probe, 'danmakuAfterEngine'))
      if (seen === 0) return done('skip', '! no live danmaku arrived after the engine loaded')
      return done(
        'fail',
        `✗ chatterbox never wrapped handleSocketMessage, ${seen} live danmaku after the engine loaded`
      )
    }
    lines.push('✓ chatterbox wrapped the engine on live danmaku')
    if (!flag(probe, 'layerAdd') || !flag(probe, 'opts')) {
      return done('fail', '✗ the engine no longer has danmaku.add or opts.userId/rnd, which the wrap relies on')
    }

    const nonce = Date.now().toString(36)
    const injected = await evaluate(
      `window.__chatterboxProdCheck.inject(${JSON.stringify(nonce)}, ${FAKE_UID}, ${JSON.stringify(SENDER_NAME)})`
    )
    const texts = ['own', 'other', 'native'].map(kind => String(readPath(injected, 'texts', kind)))
    if (!flag(injected, 'delivered')) {
      return done('fail', `✗ couldn't build test danmaku from a live one: ${JSON.stringify(injected)}`)
    }

    const readBoxes = async (): Promise<unknown[]> => {
      const value = await evaluate(`window.__chatterboxProdCheck.boxes(${JSON.stringify(texts)})`)
      return Array.isArray(value) ? value : []
    }
    let boxes: unknown[] = []
    for (let tries = 0; tries < 20; tries++) {
      await Bun.sleep(250)
      boxes = await readBoxes()
      if (boxes.length === 3 && boxes.every(box => flag(box, 'found'))) break
    }
    const playerRight = Number(await evaluate('window.__chatterboxProdCheck.playerRight()'))
    // Danmaku enter past the player's right edge; let the boxed one scroll into view for the screenshot.
    for (let tries = 0; tries < 16 && Number(readPath(boxes[0], 'right')) > playerRight; tries++) {
      await Bun.sleep(250)
      boxes = await readBoxes()
    }
    const [ownBox, otherBox, nativeBox] = boxes
    const shot = readPath(await send('Page.captureScreenshot', { format: 'png' }), 'data')
    const shotPath = join(outDir, `self-danmaku-border-${room.id}.png`)
    if (typeof shot === 'string') {
      await writeFile(shotPath, Buffer.from(shot, 'base64'))
      lines.push(`  screenshot: ${shotPath}`)
    }

    const border = (box: unknown) => String(readPath(box, 'border'))
    if (!flag(ownBox, 'found') && !flag(otherBox, 'found') && !flag(nativeBox, 'found')) {
      return done('skip', '! the engine drew none of the test danmaku (hidden danmaku layer?)')
    }
    // B站's own send is the reference box; without it this room can't tell whether ours still matches.
    if (!flag(nativeBox, 'found'))
      return done('skip', "! B站's own test send was not drawn, so there is nothing to compare")
    if (!flag(nativeBox, 'boxed')) return done('fail', "✗ B站's own send has no box any more")
    lines.push(`✓ B站's own send is boxed: ${border(nativeBox)}`)
    if (!flag(otherBox, 'found')) return done('fail', "✗ another viewer's test danmaku was not drawn")
    if (flag(otherBox, 'boxed')) return done('fail', `✗ another viewer's danmaku got a box too: ${border(otherBox)}`)
    lines.push("✓ another viewer's danmaku has no box")
    if (!flag(ownBox, 'found')) return done('fail', "✗ this viewer's echo was not drawn at all")
    if (!flag(ownBox, 'boxed')) return done('fail', "✗ this viewer's echo was drawn without a box")
    if (border(ownBox) !== border(nativeBox)) {
      return done('fail', `✗ this viewer's box (${border(ownBox)}) differs from B站's own; update SELF_BORDER_COLOR`)
    }
    lines.push(`✓ this viewer's echo has the same box: ${border(ownBox)}`)
    for (const [i, box] of [ownBox, otherBox].entries()) {
      const shown = String(readPath(box, 'shown'))
      if (shown !== SENDER_LABEL + texts[i]) return done('fail', `✗ a danmaku lacks its username: ${shown}`)
    }
    lines.push(`✓ danmaku name their sender: ${SENDER_LABEL}…`)
    return done('pass', 'PASS')
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
  }
}

async function main(): Promise<number> {
  const dist = await loadDist(args.dist)
  const chrome = findChrome()
  const rooms = await pickRooms()
  const outDir = args.out ? resolve(args.out) : await mkdtemp(join(tmpdir(), 'chatterbox-self-border-'))
  await mkdir(outDir, { recursive: true })
  console.log(`build:  ${args.dist} (${dist.version})`)
  console.log(`chrome: ${chrome}`)
  const sources = [
    `(${pageAgent})()`,
    `(${gmShim})(${JSON.stringify({ selfDanmakuBorder: true })}, ${JSON.stringify(dist.version)})`,
    `if (location.hostname === 'live.bilibili.com') {\n${dist.code}\n}`,
  ]
  const { cdp, close } = await launchChrome(chrome)
  const stop = () => close().finally(() => process.exit(130))
  process.once('SIGINT', stop)
  try {
    for (const room of rooms) {
      console.log(`\nroom ${room.label}`)
      const outcome = await checkRoom(cdp, room, sources, outDir)
      for (const line of outcome.lines) console.log(line)
      if (outcome.status !== 'skip') return outcome.status === 'pass' ? 0 : 1
    }
    console.log(`\n✗ none of ${rooms.length} room(s) could run the check`)
    return 1
  } finally {
    process.off('SIGINT', stop)
    cdp.close()
    await close()
  }
}

process.exitCode = await main()
