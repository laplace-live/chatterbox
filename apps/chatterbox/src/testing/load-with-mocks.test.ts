import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { loadWithMocks } from './load-with-mocks'

const dir = mkdtempSync(join(tmpdir(), 'load-with-mocks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const fixture = join(dir, 'children.tsx')
writeFileSync(
  fixture,
  `
  export const Positional = () => <p class='x'>a{'b'}</p>
  export const PositionalOverProp = () => <p children='x'>a</p>
  export const ViaProp = () => <p children='a' />
  export const ViaSpread = (props: object) => <p {...props} />
  `
)

interface Fixture {
  Positional: () => unknown
  PositionalOverProp: () => unknown
  ViaProp: () => unknown
  ViaSpread: (props: object) => unknown
}

const jsx = await loadWithMocks<Fixture>(pathToFileURL(fixture), {})

test('JSX keeps positional children as an array', () => {
  expect(jsx.Positional()).toEqual({ type: 'p', props: { class: 'x', children: ['a', 'b'] } })
  expect(jsx.PositionalOverProp()).toEqual({ type: 'p', props: { children: ['a'] } })
})

test('JSX keeps children given as a prop or through a spread', () => {
  expect(jsx.ViaProp()).toEqual({ type: 'p', props: { children: 'a' } })
  expect(jsx.ViaSpread({ id: 'y', children: ['a', 'b'] })).toEqual({
    type: 'p',
    props: { id: 'y', children: ['a', 'b'] },
  })
})
