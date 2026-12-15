import { expect, test } from 'bun:test'

import * as utils from '../lib/utils'
import { loadWithMocks } from '../testing/load-with-mocks'
import { findVNodes } from '../testing/vnodes'

const Combobox = () => null
const { PromptPicker } = await loadWithMocks<typeof import('./prompt-picker')>(
  new URL('./prompt-picker.tsx', import.meta.url),
  { '../lib/utils': utils, './ui/combobox': { Combobox } }
)

/** The picker's option labels for `prompts`. */
function labels(prompts: string[], previewGraphemes?: number): unknown[] {
  const tree = PromptPicker({ prompts, activeIndex: 0, onActiveIndexChange: () => {}, previewGraphemes })
  const options = findVNodes(tree, ({ type }) => type === Combobox)[0]?.props.options
  if (!Array.isArray(options)) throw new Error('no options')
  return options.map(option => (utils.isRecord(option) ? option.label : undefined))
}

test('previews each first line, cut to 24 graphemes with an ellipsis by default', () => {
  expect(labels(['好'.repeat(24), `${'好'.repeat(25)}\n第二行`, '👍🏻'.repeat(25), ' \n第二行'])).toEqual([
    `1: ${'好'.repeat(24)}`,
    `2: ${'好'.repeat(24)}…`,
    `3: ${'👍🏻'.repeat(24)}…`,
    '4: (空)',
  ])
})

test('previewGraphemes sets the cut', () => {
  expect(labels(['好'.repeat(16), '好'.repeat(17)], 16)).toEqual([`1: ${'好'.repeat(16)}`, `2: ${'好'.repeat(16)}…`])
})
