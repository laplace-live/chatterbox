import { describe, expect, test } from 'bun:test'

import { md5 } from './md5'

/** Source-of-truth MD5 via Bun's native hasher; verifies our impl on multi-byte UTF-8, not just ASCII. */
function referenceMd5(str: string): string {
  return new Bun.CryptoHasher('md5').update(str).digest('hex')
}

const inputs: { label: string; value: string }[] = [
  { label: 'empty string', value: '' },
  { label: 'ascii word', value: 'hello' },
  { label: 'ascii sentence', value: 'The quick brown fox jumps over the lazy dog' },
  { label: 'digits', value: '123456' },
  { label: 'email', value: 'test@example.com' },
  { label: 'ascii with punctuation', value: 'Hello World!' },
  { label: 'multibyte: 中文 + ascii', value: 'LAPLACE 弹幕助手' },
  { label: 'multibyte: all 中文', value: '哔哩哔哩直播间' },
  { label: 'long ascii (100 chars)', value: 'a'.repeat(100) },
  { label: 'mixed 中英文 + digits', value: 'Mixed 中英文 Text 123' },
  { label: 'special chars', value: 'special!@#$%^&*()chars' },
  { label: 'whitespace control chars', value: '\n\t\r' },
  { label: 'json', value: '{"key": "value"}' },
  { label: 'url', value: 'https://live.bilibili.com/12345' },
]

// Padding edges: 55 and 119 bytes fill one and two blocks; 63 and 64 put the 0x80 byte at a block's end and start.
const paddingEdges = [55, 56, 63, 64, 119, 120].flatMap(bytes => [
  { label: `${bytes} ascii bytes`, bytes, value: 'a'.repeat(bytes) },
  { label: `${bytes} bytes of 中文 + ascii`, bytes, value: '中'.repeat(Math.floor(bytes / 3)) + 'a'.repeat(bytes % 3) },
  {
    label: `${bytes} bytes of emoji + ascii`,
    bytes,
    value: '😀'.repeat(Math.floor(bytes / 4)) + 'a'.repeat(bytes % 4),
  },
])

const nonBmp = [
  { label: 'emoji', value: '😀' },
  { label: 'emoji ZWJ sequence', value: '👨‍👩‍👧‍👦' },
  { label: 'emoji with skin tone + 中文', value: '👍🏻 好耶' },
  { label: 'CJK extension B', value: '𠮷野家' },
]

describe('md5', () => {
  test.each(inputs)('matches reference MD5 for $label', ({ value }) => {
    expect(md5(value)).toBe(referenceMd5(value))
  })

  test.each(paddingEdges)('matches reference MD5 for $label', ({ bytes, value }) => {
    expect(new TextEncoder().encode(value)).toHaveLength(bytes)
    expect(md5(value)).toBe(referenceMd5(value))
  })

  test.each(nonBmp)('matches reference MD5 for non-BMP text: $label', ({ value }) => {
    expect(md5(value)).toBe(referenceMd5(value))
  })
})
