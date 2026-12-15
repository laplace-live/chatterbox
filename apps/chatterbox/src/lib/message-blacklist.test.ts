import { describe, expect, test } from 'bun:test'

import { compileMessageBlacklist, isRegexEntry, testMessageBlacklist, validateRegexEntry } from './message-blacklist'

/**
 * `/.../flags` keys are regex (substring match); anything else is a literal (whole trimmed message).
 * `g`/`y` stripped before compile so repeated `.test()` can't desync via shared `lastIndex`; invalid patterns skipped at match-time, not thrown.
 */
describe('regex entry parsing', () => {
  test.each([
    { key: '/口.*交/', source: '口.*交', flags: '' },
    { key: '/口.*交/i', source: '口.*交', flags: 'i' },
    { key: '/a/gimsuy', source: 'a', flags: 'imsu' },
  ])('$key → regex', ({ key, source, flags }) => {
    const { literals, regexes } = compileMessageBlacklist([key])
    expect(literals.size).toBe(0)
    expect(regexes.map(re => ({ source: re.source, flags: re.flags }))).toEqual([{ source, flags }])
  })

  test.each([
    { label: 'plain text', key: '口交' },
    { label: 'leading slash only', key: '/abc' },
    { label: 'trailing slash only', key: 'abc/' },
    { label: 'empty body', key: '//' },
    { label: 'empty string', key: '' },
  ])('$label → literal', ({ key }) => {
    expect(isRegexEntry(key)).toBe(false)
    expect(compileMessageBlacklist([key])).toEqual({ literals: new Set([key]), regexes: [] })
  })
})

describe('isRegexEntry', () => {
  test('slash-wrapped is a regex', () => {
    expect(isRegexEntry('/a/')).toBe(true)
  })
  test('plain text is a literal', () => {
    expect(isRegexEntry('口交')).toBe(false)
  })
})

describe('validateRegexEntry', () => {
  test.each([
    { label: 'literal', input: '口交' },
    { label: 'valid regex', input: '/口.*交/' },
    { label: 'valid regex with flags', input: '/口.*交/i' },
  ])('$label → ok', ({ input }) => {
    expect(validateRegexEntry(input).ok).toBe(true)
  })

  test.each([
    { label: 'unbalanced group', input: '/(/' },
    { label: 'invalid flags', input: '/a/zzz' },
  ])('$label → not ok', ({ input }) => {
    expect(validateRegexEntry(input).ok).toBe(false)
  })
})

describe('compileMessageBlacklist + testMessageBlacklist', () => {
  test('literal matches the whole message exactly', () => {
    const c = compileMessageBlacklist(['口交'])
    expect(testMessageBlacklist(c, '口交')).toBe(true)
    expect(testMessageBlacklist(c, '我口交了')).toBe(false)
  })

  test('regex matches anywhere in the message', () => {
    const c = compileMessageBlacklist(['/口.*交/'])
    expect(testMessageBlacklist(c, '口交')).toBe(true)
    expect(testMessageBlacklist(c, '口***交')).toBe(true)
    expect(testMessageBlacklist(c, '口泽满灰交')).toBe(true)
    expect(testMessageBlacklist(c, '无关弹幕')).toBe(false)
  })

  test('case-insensitive flag is honoured', () => {
    const c = compileMessageBlacklist(['/abc/i'])
    expect(testMessageBlacklist(c, 'xxABCxx')).toBe(true)
  })

  test('g flag does not desync across repeated tests', () => {
    // Without stripping `g`, shared `lastIndex` makes the 2nd call miss.
    const c = compileMessageBlacklist(['/口/g'])
    expect(testMessageBlacklist(c, '口')).toBe(true)
    expect(testMessageBlacklist(c, '口')).toBe(true)
  })

  test('invalid pattern is skipped, not thrown', () => {
    const c = compileMessageBlacklist(['/(/', '口交'])
    expect(c.regexes).toHaveLength(0)
    expect(testMessageBlacklist(c, '口交')).toBe(true)
    expect(testMessageBlacklist(c, 'anything')).toBe(false)
  })

  test('mixed literal + regex entries', () => {
    const c = compileMessageBlacklist(['草', '/口.*交/i'])
    expect(testMessageBlacklist(c, '草')).toBe(true)
    expect(testMessageBlacklist(c, '口XX交')).toBe(true)
    // Literal is exact: a superstring does not match.
    expect(testMessageBlacklist(c, '草泥马')).toBe(false)
  })
})
