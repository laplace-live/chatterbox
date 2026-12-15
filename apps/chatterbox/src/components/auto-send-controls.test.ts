import { expect, test } from 'bun:test'

import * as utils from '../lib/utils'
import { loadWithFakeGm } from '../testing/fake-gm'
import { loadWithMocks } from '../testing/load-with-mocks'
import { findVNodes } from '../testing/vnodes'

/** The template picker's option labels, over a fresh store holding the saved `templates`. */
async function templateLabels(templates: string[]): Promise<unknown[]> {
  const store = await loadWithFakeGm<typeof import('../lib/store')>(new URL('../lib/store.ts', import.meta.url), [
    ['MsgTemplates', templates],
  ])
  const Stub = () => null
  const Combobox = () => null
  const controls = await loadWithMocks<typeof import('./auto-send-controls')>(
    new URL('./auto-send-controls.tsx', import.meta.url),
    {
      '../lib/emoticon': { isEmoteId: () => false },
      '../lib/llm-tasks': { isLlmReady: () => false },
      '../lib/log': { appendLog: () => {} },
      '../lib/loop': { cancelLoop: () => {} },
      '../lib/replacement': { applyReplacements: (text: string) => text },
      '../lib/store': store,
      '../lib/utils': utils,
      './send-panel-controls': { persistRoomStateCheckbox: Stub, yoloControls: Stub },
      './ui/accordion': { AccordionContent: Stub, AccordionItem: Stub, AccordionTrigger: Stub },
      './ui/button': { Button: Stub },
      './ui/checkbox': { Checkbox: Stub },
      './ui/combobox': { Combobox },
      './ui/input': { Input: Stub },
      './ui/label': { Label: Stub },
      './ui/textarea': { Textarea: Stub },
    }
  )
  const options = findVNodes(controls.AutoSendControls(), ({ type }) => type === Combobox)[0]?.props.options
  if (!Array.isArray(options)) throw new Error('no template picker')
  return options.map(option => (utils.isRecord(option) ? option.label : undefined))
}

test('a first line of up to 40 graphemes shows in full', async () => {
  const labels = await templateLabels(['好'.repeat(11), `${'好'.repeat(40)}\n第二行`, '👍🏻'.repeat(40)])
  expect(labels).toEqual([`1: ${'好'.repeat(11)}`, `2: ${'好'.repeat(40)}`, `3: ${'👍🏻'.repeat(40)}`])
})

test('a longer first line is cut to 40 graphemes with an ellipsis', async () => {
  const labels = await templateLabels(['好'.repeat(41), ''])
  expect(labels).toEqual([`1: ${'好'.repeat(40)}…`, '2: (空)'])
})
