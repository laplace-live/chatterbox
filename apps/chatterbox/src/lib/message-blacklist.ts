// 自动融入 message blacklist: a key is a plain-text literal (exact whole-message match) or a `/pattern/flags` regex
// matched as a SUBSTRING.

import { errorMessage } from './utils'

export type RegexValidation = { ok: true } | { ok: false; error: string }

export interface CompiledBlacklist {
  /** Literal entries — matched by exact whole-message equality. */
  literals: Set<string>
  /** Pre-compiled regex entries — matched as a substring via `.test`. */
  regexes: RegExp[]
}

// Greedy `(.+)` keeps everything up to the LAST slash as source, so `/a\/b/` parses per JS regex-literal convention.
const REGEX_ENTRY_RE = /^\/(.+)\/([a-z]*)$/

/** Whether a stored key is a regex entry (drives the UI "正则" badge). */
export function isRegexEntry(key: string): boolean {
  return REGEX_ENTRY_RE.test(key)
}

/** Compile a `/pattern/flags` key, or `null` for a literal; throws on an invalid pattern. */
function compileRegexEntry(key: string): RegExp | null {
  const m = REGEX_ENTRY_RE.exec(key)
  // Drop `g`/`y`: they make a reused `RegExp.test()` stateful via `lastIndex`, alternating hit/miss.
  return m ? new RegExp(m[1], m[2].replace(/[gy]/g, '')) : null
}

/**
 * Validate blacklist input: literals always pass, regex entries must compile.
 * @returns the `RegExp` error message on failure so the caller can surface it.
 */
export function validateRegexEntry(input: string): RegexValidation {
  try {
    compileRegexEntry(input)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

/** Compile keys into a matcher; an invalid regex is skipped, not thrown, so the danmaku hot path can't crash. */
export function compileMessageBlacklist(keys: Iterable<string>): CompiledBlacklist {
  const literals = new Set<string>()
  const regexes: RegExp[] = []
  for (const key of keys) {
    try {
      const regex = compileRegexEntry(key)
      if (regex) regexes.push(regex)
      else literals.add(key)
    } catch {
      // Malformed pattern — drop it rather than poison the matcher.
    }
  }
  return { literals, regexes }
}

/** True when `text` (an already-trimmed danmaku) hits the blacklist via exact literal or regex substring match. */
export function testMessageBlacklist(compiled: CompiledBlacklist, text: string): boolean {
  return compiled.literals.has(text) || compiled.regexes.some(re => re.test(text))
}
