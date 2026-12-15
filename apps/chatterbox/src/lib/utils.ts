import { CST_TIMEZONE, DEFAULT_INVISIBLE_CHAR, INVISIBLE_CHAR_CUSTOM, INVISIBLE_CHAR_PRESETS } from './const'

/** 1σ of send-interval jitter as a fraction of the base interval; samples clamped to ±2σ. */
const SEND_JITTER_SIGMA = 0.2

const graphemeSegmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })

/** Splits a string into grapheme clusters (user-perceived characters). */
export function getGraphemes(str: string): string[] {
  return Array.from(graphemeSegmenter.segment(str), ({ segment }) => segment)
}

/** Emoji-safe split of text into parts by maximum grapheme length. */
export function trimText(text: string, maxLength: number): string[] {
  const graphemes = getGraphemes(text)
  if (graphemes.length <= maxLength) return [text]

  const parts: string[] = []
  let currentPart: string[] = []
  for (const char of graphemes) {
    if (currentPart.length >= maxLength) {
      parts.push(currentPart.join(''))
      currentPart = []
    }
    currentPart.push(char)
  }
  parts.push(currentPart.join(''))
  return parts
}

/** First line of `text`, cut with an ellipsis past `maxGraphemes`; `(空)` keeps an empty draft pickable. */
export function previewFirstLine(text: string, maxGraphemes: number): string {
  const firstLine = text.split('\n')[0].trim()
  if (!firstLine) return '(空)'
  return getGraphemes(firstLine).length > maxGraphemes ? `${trimText(firstLine, maxGraphemes)[0]}…` : firstLine
}

/**
 * Bilibili `/msg/send` unit weight per Unicode code point: printable ASCII (`0x20..0x7E`) = 1, any other code point (CJK, symbol, or astral emoji) = 2.
 * Matched against `getInfoByUser`'s `data.property.danmu.length` (`80` = 40 CJK/emoji chars or 80 ASCII chars; B站 web `utilDanmuLength` multiplies by UTF-16 `ch.length`, over-counting astral emojis as 4).
 */
export function getDanmakuUnits(text: string): number {
  let units = 0
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    units += code >= 0x20 && code <= 0x7e ? 1 : 2
  }
  return units
}

/**
 * Splits `text` into chunks whose {@link getDanmakuUnits} stay within `maxUnits`, keeping grapheme clusters intact
 * unless a single cluster exceeds `maxUnits` (fallen back to code-point cuts; a 2-unit code point wider than `maxUnits = 1` is emitted whole).
 */
export function trimDanmakuByUnits(text: string, maxUnits: number): string[] {
  if (!text || maxUnits <= 0 || getDanmakuUnits(text) <= maxUnits) return [text]

  const parts: string[] = []
  let current: string[] = []
  let currentUnits = 0

  const pushPiece = (piece: string, units: number) => {
    if (current.length > 0 && currentUnits + units > maxUnits) {
      parts.push(current.join(''))
      current = [piece]
      currentUnits = units
    } else {
      current.push(piece)
      currentUnits += units
    }
  }

  for (const grapheme of getGraphemes(text)) {
    const units = getDanmakuUnits(grapheme)
    if (units <= maxUnits) {
      pushPiece(grapheme, units)
    } else {
      for (const cp of grapheme) {
        pushPiece(cp, getDanmakuUnits(cp))
      }
    }
  }

  if (current.length > 0) parts.push(current.join(''))
  return parts
}

/** Strips trailing punctuation (for live captions). */
export function stripTrailingPunctuation(text: string): string {
  return text.replace(/[.,!?;:。，、！？；：…]+$/, '')
}

const SENTENCE_PUNCT = new Set(['.', '?', '!', '。', '？', '！', '…'])
const CLAUSE_PUNCT = new Set([',', ';', ':', '、', '，', '；', '：'])

/**
 * Length-bounded grapheme split preferring natural breaks (sentence punct, then
 * clause punct, then whitespace within `lookback`) over a blind cut at `maxLen`.
 * Tail smaller than `minTail` steals graphemes from the previous chunk; `maxLen` still holds.
 */
export function splitTextSmart(text: string, maxLen: number): string[] {
  if (!text || maxLen <= 0) return [text]
  const graphemes = getGraphemes(text)
  if (graphemes.length <= maxLen) return [text]

  const lookback = Math.max(4, Math.floor(maxLen / 3))
  // Cap minTail at maxLen so the rebalance can't grow a chunk past maxLen.
  const minTail = Math.min(maxLen, Math.max(3, Math.floor(maxLen / 8)))

  const isWs = (g: string): boolean => g.length === 1 && /\s/.test(g)

  const parts: string[] = []
  let i = 0
  while (i < graphemes.length) {
    // Skip leading whitespace so a cut after "punct + space" leaves no stray leading space.
    while (i < graphemes.length && isWs(graphemes[i])) i++
    if (i >= graphemes.length) break

    if (graphemes.length - i <= maxLen) {
      parts.push(graphemes.slice(i).join(''))
      break
    }
    const windowEnd = i + maxLen
    const minBreak = Math.max(i + 1, windowEnd - lookback)
    const lastBreak = (isBreak: (g: string) => boolean): number => {
      for (let j = windowEnd - 1; j >= minBreak; j--) if (isBreak(graphemes[j])) return j
      return -1
    }
    const sentence = lastBreak(g => SENTENCE_PUNCT.has(g))
    const punct = sentence !== -1 ? sentence : lastBreak(g => CLAUSE_PUNCT.has(g))
    const space = punct === -1 ? lastBreak(isWs) : -1
    // Cut after punctuation, else at whitespace (consumed so it lands in neither chunk), else blindly.
    const cut = punct !== -1 ? punct + 1 : space !== -1 ? space : windowEnd
    parts.push(graphemes.slice(i, cut).join(''))
    i = space !== -1 ? space + 1 : cut
  }

  if (parts.length >= 2) {
    const lastG = getGraphemes(parts[parts.length - 1])
    if (lastG.length < minTail) {
      const prevG = getGraphemes(parts[parts.length - 2])
      const transfer = Math.min(minTail - lastG.length, prevG.length - 1)
      if (transfer > 0) {
        parts[parts.length - 2] = prevG.slice(0, prevG.length - transfer).join('')
        parts[parts.length - 1] = prevG.slice(prevG.length - transfer).join('') + parts[parts.length - 1]
      }
    }
  }

  return parts
}

function pathSegments(url: string): string[] {
  return new URL(url).pathname.split('/').filter(segment => segment !== '')
}

/** Extracts the room number from a Bilibili live room URL. */
export function extractRoomNumber(url: string): string | undefined {
  return pathSegments(url).find(segment => Number.isInteger(Number(segment)))
}

/**
 * Extracts the BV id from a Bilibili video URL. Case-sensitive (base58).
 * @returns undefined for paths with no BV id (e.g. legacy `/video/av170001`).
 */
export function extractBvid(url: string): string | undefined {
  return pathSegments(url).find(segment => /^BV[0-9A-Za-z]+$/.test(segment))
}

/** True when `raw` is an absolute http(s) URL. Protocol is checked because `new URL` parses schemeless `host:port` with a bogus protocol. */
export function isHttpUrl(raw: string): boolean {
  try {
    return /^https?:$/.test(new URL(raw).protocol)
  } catch {
    return false
  }
}

/** True for any non-null object (arrays included), so untyped JSON/page globals can be read key-by-key as `unknown`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Reads `value[k0][k1]…` off untyped data via plain property access; undefined once a hop isn't an object. */
export function readPath(value: unknown, ...keys: string[]): unknown {
  let current = value
  for (const key of keys) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

/** Own data property `key` of untyped `value` (no prototype or getter reads); undefined when absent. */
export function readField(value: unknown, key: string): unknown {
  return isRecord(value) ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined
}

/** `readField` narrowed to a string (or `undefined` if absent / not a string). */
export function readStringField(value: unknown, key: string): string | undefined {
  const field = readField(value, key)
  return typeof field === 'string' ? field : undefined
}

/** JSON.parse of the outermost `{…}` in `text`, for JSON wrapped in prose or a code fence; undefined when absent or invalid. */
export function parseEmbeddedJson(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}

/** `module_author` of the `MODULE_TYPE_AUTHOR` entry in an opus `__INITIAL_STATE__`; `pub_ts` is Unix seconds. */
function findOpusModuleAuthor(initialState: unknown): unknown {
  const modules = readPath(initialState, 'detail', 'modules')
  if (!Array.isArray(modules)) return undefined
  const authorModule: unknown = modules.find(m => readPath(m, 'module_type') === 'MODULE_TYPE_AUTHOR')
  return readPath(authorModule, 'module_author')
}

/**
 * Extracts the author's UID from an opus page's SSR snapshot (prefers module `mid`, falls back to `basic.uid`).
 * The URL carries the post id not a uid, so identity comes from the global, not the path.
 * DOM is deliberately not scraped: opus pages link to unrelated users (fav lists, recs). Traverses defensively.
 */
export function extractOpusAuthorUid(initialState: unknown): number | undefined {
  const authorMid = readPath(findOpusModuleAuthor(initialState), 'mid')
  if (typeof authorMid === 'number' && Number.isFinite(authorMid) && authorMid > 0) return authorMid

  const uid = Number(readPath(initialState, 'detail', 'basic', 'uid'))
  if (Number.isFinite(uid) && uid > 0) return uid

  return undefined
}

/**
 * Extracts the opus publish date as `YYYY-MM-DD` from the SSR snapshot, or undefined if no usable pub_ts.
 * Uses `pub_ts` not `pub_time` (the latter reads "编辑于 …" after an edit). Asia/Shanghai: timestamps are Beijing time.
 */
export function extractOpusPubDate(initialState: unknown): string | undefined {
  const seconds = Number(readPath(findOpusModuleAuthor(initialState), 'pub_ts'))
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return new Date(seconds * 1000).toLocaleDateString('en-CA', {
    timeZone: CST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

/**
 * Compact "X 天前/月前/年前" for Unix-ms timestamps; day granularity since
 * the data isn't real-time (finer precision would mislead).
 */
export function formatRelativeDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '未知'
  const diff = Date.now() - ts
  if (diff < 0) return '未来'
  const days = Math.floor(diff / 86400_000)
  if (days < 1) return '今天'
  if (days < 30) return `${days} 天前`
  if (days < 365) return `${Math.floor(days / 30)} 个月前`
  return `${Math.floor(days / 365)} 年前`
}

/**
 * Builds the laplace.live /ovu contribution link: `?uid=<uid>[&source=<url>][&date=<YYYY-MM-DD>]`.
 * `source` and `date` are only known on `/opus/*` pages, so they're optional.
 */
export function buildOvuContributeUrl(
  uid: number,
  opts: { source?: string | null; date?: string | null } = {}
): string {
  const params = new URLSearchParams({ uid: String(uid) })
  if (opts.source) params.set('source', opts.source)
  if (opts.date) params.set('date', opts.date)
  return `https://laplace.live/ovu?${params.toString()}`
}

/**
 * Builds the laplace.live /memes link: `[?contribute=<streamer uid>][&content=<text>]`.
 * Either param opens the site's contribute dialog, prefilled with what was given.
 */
export function buildMemeContributeUrl(streamerUid: number | null, content?: string): string {
  const params = new URLSearchParams()
  if (streamerUid) params.set('contribute', String(streamerUid))
  if (content) params.set('content', content)
  const query = params.toString()
  return query ? `https://laplace.live/memes?${query}` : 'https://laplace.live/memes'
}

/** Runs `cb` once the DOM is parsed — immediately if already done, else on `DOMContentLoaded`. */
export function whenDomReady(cb: () => void): void {
  if (document.readyState !== 'loading') cb()
  else document.addEventListener('DOMContentLoaded', () => cb(), { once: true })
}

/**
 * Emote-safe insertion slots for `graphemes`: slot `k` inserts before `graphemes[k]` (or at the end
 * when `k === length`). Every slot strictly inside a balanced `[...]` bracket is excluded, since a
 * char there breaks B站 emote rendering; unbalanced brackets restrict nothing. Outer ends are always
 * valid, so a non-empty string always has ≥2 slots.
 */
function allowedInsertIndices(graphemes: string[]): number[] {
  const forbidden = new Set<number>()
  let openAt = -1
  for (let i = 0; i < graphemes.length; i++) {
    const g = graphemes[i]
    if (g === '[') {
      openAt = i
    } else if (g === ']' && openAt !== -1) {
      // `close` inclusive: inserting before `]` is still inside the bracket.
      for (let k = openAt + 1; k <= i; k++) forbidden.add(k)
      openAt = -1
    }
  }
  return Array.from({ length: graphemes.length + 1 }, (_, k) => k).filter(k => !forbidden.has(k))
}

/**
 * Inserts `char` at a random emote-safe position. When `avoidIndex` is set and another slot exists,
 * that slot is skipped so a repeated message never varies at the same spot twice in a row.
 * @returns the new text and the chosen grapheme index (offset into the ORIGINAL `text`; -1 for empty input).
 */
export function insertRandomChar(text: string, char: string, avoidIndex?: number): { text: string; index: number } {
  if (!text) return { text, index: -1 }

  const graphemes = getGraphemes(text)
  // Both outer slots are always allowed, so skipping `avoidIndex` still leaves at least one.
  const allowed = allowedInsertIndices(graphemes).filter(k => k !== avoidIndex)
  const idx = allowed[Math.floor(Math.random() * allowed.length)]
  graphemes.splice(idx, 0, char)
  return { text: graphemes.join(''), index: idx }
}

/** Inserts `char` at a random grapheme- and emote-safe position for dedup-bypass. */
export function addRandomCharacter(text: string, char: string): string {
  return insertRandomChar(text, char).text
}

/** Formats each code point as `U+XXXX`, space-separated. */
export function formatCodePoints(str: string): string {
  return Array.from(str, c => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ')
}

/**
 * Parses the custom insert-char field. Input made only of `U+XXXX` code points (whitespace-separated) is decoded,
 * since invisible chars can't be typed; anything else is literal. `null` = surrogate or out-of-range code point.
 */
export function parseCustomChar(input: string): string | null {
  if (!/^\s*(?:U\+[0-9a-f]{4,6}\s*)+$/i.test(input)) return input
  let out = ''
  for (const [, hex] of input.matchAll(/U\+([0-9a-f]{4,6})/gi)) {
    const cp = Number.parseInt(hex, 16)
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null
    out += String.fromCodePoint(cp)
  }
  return out
}

/** Resolves the char to insert; an unknown preset or empty/invalid custom input falls back to `DEFAULT_INVISIBLE_CHAR`. */
export function resolveInvisibleChar(preset: string, custom: string): string {
  if (preset === INVISIBLE_CHAR_CUSTOM) return parseCustomChar(custom) || DEFAULT_INVISIBLE_CHAR
  return INVISIBLE_CHAR_PRESETS.some(p => p.char === preset) ? preset : DEFAULT_INVISIBLE_CHAR
}

/**
 * One sample from a standard normal (mean 0, variance 1) via Box-Muller (cosine half only).
 * `u1 || 1e-9` guards `Math.random() === 0`, which would give `log(0)` and propagate NaN.
 */
function sampleStandardNormal(): number {
  const u1 = Math.random() || 1e-9
  const u2 = Math.random()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

/**
 * Sleep duration (ms) between auto-send iterations: `intervalSeconds * 1000` plus optional
 * Gaussian jitter (σ = `SEND_JITTER_SIGMA * baseMs`, clamped ±2σ). Result clamped ≥ 0 for `setTimeout`.
 */
export function resolveSendDelayMs(intervalSeconds: number, random: boolean): number {
  const baseMs = intervalSeconds * 1000
  if (!random) return Math.max(0, baseMs)
  const sigmaMs = baseMs * SEND_JITTER_SIGMA
  const clampedSample = Math.max(-2, Math.min(2, sampleStandardNormal()))
  return Math.max(0, Math.round(baseMs + clampedSample * sigmaMs))
}

/** Resolves `true` after `ms`, or `false` as soon as `signal` aborts. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve(false)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      // Detach so a long-lived signal doesn't collect one listener per sleep.
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** A caught value's message: `err.message` for an `Error`, else `String(err)`. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Save `payload` as a pretty-printed JSON download named `fileName`. */
export function downloadJson(fileName: string, payload: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/** Maps Bilibili danmaku error codes to human-readable messages. */
export function formatDanmakuError(error: string | undefined): string {
  if (!error) return '未知错误'
  if (error === 'f') return 'f - 包含全局屏蔽词'
  if (error === 'k') return 'k - 包含房间屏蔽词'
  return error
}

/** Splits lines, optionally inserts `randomChar` into each, and chunks each line within `maxUnits` Bilibili half-width units. */
export function processDanmakuMessages(text: string, maxUnits: number, randomChar?: string): string[] {
  return text
    .split('\n')
    .flatMap(line =>
      trimDanmakuByUnits(randomChar && line.trim() ? addRandomCharacter(line, randomChar) : line, maxUnits)
    )
    .filter(line => line.trim())
}

/** Counts how many danmaku messages `text` produces under `maxUnits` (shared by 独轮车 and 常规发送 `x 条` readouts). */
export function countDanmakuMessages(
  text: string,
  maxUnits: number,
  opts: {
    isEmote?: (line: string) => boolean
    trimLines?: boolean
    transformLine?: (line: string) => string
    randomChar?: string
  } = {}
): number {
  if (!text) return 0
  let count = 0
  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (opts.isEmote?.(trimmed)) {
      count += 1
      continue
    }
    const baseLine = opts.trimLines ? trimmed : rawLine
    const transformed = opts.transformLine ? opts.transformLine(baseLine) : baseLine
    for (const subLine of transformed.split('\n')) {
      const trimmedSub = subLine.trim()
      if (!trimmedSub) continue
      if (opts.isEmote?.(trimmedSub)) {
        count += 1
        continue
      }
      const line = opts.randomChar ? opts.randomChar + subLine : subLine
      count += trimDanmakuByUnits(line, maxUnits).filter(chunk => chunk.trim()).length
    }
  }
  return count
}

/**
 * Whether a CDN `host` (`https://<host>`, no path) points at a raw IP rather than a hostname.
 * Matches IPv4 (with optional port) and bracketed IPv6; hostnames with a non-numeric label return false.
 */
export function isIpHost(host: string): boolean {
  const authority = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (authority.startsWith('[') && authority.includes(']')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(authority.replace(/:\d+$/, ''))
}
