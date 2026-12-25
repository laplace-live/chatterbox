import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'

import { loadWithFakeGm } from '../testing/fake-gm'
import { loadWithMocks } from '../testing/load-with-mocks'
import { findVNodes } from '../testing/vnodes'

/** The section's element tree over a fresh store, which holds every setting's default. */
async function renderSection() {
  const store = await loadWithFakeGm<typeof import('../lib/store')>(new URL('../lib/store.ts', import.meta.url))
  const Stub = () => null
  const section = await loadWithMocks<typeof import('./ai-chat-section')>(
    new URL('./ai-chat-section.tsx', import.meta.url),
    {
      '@preact/signals': { useSignal: signal },
      'preact/hooks': { useEffect: () => {} },
      '../lib/ai-chat': {
        aiChatHistory: signal([]),
        aiChatLastGenAt: signal(null),
        aiChatLastPromptTokens: signal(null),
        aiChatStatus: signal('idle'),
        aiChatSttCooldownUntil: signal(0),
        aiChatViewerCount: signal(0),
        aiChatVisionNote: signal(''),
        getAiChatSttCooldownSec: () => 15,
        pendingCandidates: signal([]),
      },
      '../lib/llm-tasks': { describeLlmGap: () => null },
      '../lib/store': store,
      '../lib/vision/availability': {},
      '../lib/vision/captioner': {},
      '../lib/vision/frame-sampler': {},
      './prompt-picker': { PromptPicker: Stub },
      './ui/accordion': { AccordionContent: Stub, AccordionItem: Stub, AccordionTrigger: Stub },
      './ui/button': { Button: Stub },
      './ui/checkbox': { Checkbox: Stub },
      './ui/input': { Input: Stub },
      './ui/label': { Label: Stub },
      './ui/scroll-area': { ScrollArea: Stub },
    }
  )
  return { store, tree: section.AiChatSection() }
}

/** Fires input `id`'s `input` event with `value`; a number input reports unparsable text as ''. */
function typeInto(tree: unknown, id: string, value: string): void {
  const onInput = findVNodes(tree, ({ props }) => props.id === id)[0]?.props.onInput
  if (typeof onInput !== 'function') throw new Error(`No input #${id}`)
  onInput({ currentTarget: { value } })
}

describe('AI 融入高级设置', () => {
  test('a cleared or unparsable number field restores its setting’s default', async () => {
    const { store, tree } = await renderSection()
    const fields = {
      aiChatMaxMsgLen: store.aiChatMaxMessageLength,
      aiChatViewerInterval: store.aiChatViewerInterval,
      aiChatViewerWindow: store.aiChatViewerWindow,
      aiChatContextMax: store.aiChatContextMaxChars,
      aiChatTemperature: store.aiChatTemperature,
      aiChatSttCooldownSec: store.aiChatSttCooldownSec,
    }
    for (const [id, setting] of Object.entries(fields)) {
      const defaultValue = setting.value
      typeInto(tree, id, '1')
      expect(setting.value).not.toBe(defaultValue)
      typeInto(tree, id, '')
      expect({ id, value: setting.value }).toEqual({ id, value: defaultValue })
    }
  })

  test('auto cooldown disables the fixed cooldown input', async () => {
    const store = await loadWithFakeGm<typeof import('../lib/store')>(new URL('../lib/store.ts', import.meta.url))
    store.aiChatSttCooldownAuto.value = true
    const Stub = () => null
    const section = await loadWithMocks<typeof import('./ai-chat-section')>(
      new URL('./ai-chat-section.tsx', import.meta.url),
      {
        '@preact/signals': { useSignal: signal },
        'preact/hooks': { useEffect: () => {} },
        '../lib/ai-chat': {
          aiChatHistory: signal([]),
          aiChatLastGenAt: signal(null),
          aiChatLastPromptTokens: signal(null),
          aiChatStatus: signal('idle'),
          aiChatSttCooldownUntil: signal(0),
          aiChatViewerCount: signal(0),
          aiChatVisionNote: signal(''),
          getAiChatSttCooldownSec: () => 15,
          pendingCandidates: signal([]),
        },
        '../lib/llm-tasks': { describeLlmGap: () => null },
        '../lib/store': store,
        '../lib/vision/availability': {},
        '../lib/vision/captioner': {},
        '../lib/vision/frame-sampler': {},
        './prompt-picker': { PromptPicker: Stub },
        './ui/accordion': { AccordionContent: Stub, AccordionItem: Stub, AccordionTrigger: Stub },
        './ui/button': { Button: Stub },
        './ui/checkbox': { Checkbox: Stub },
        './ui/input': { Input: Stub },
        './ui/label': { Label: Stub },
        './ui/scroll-area': { ScrollArea: Stub },
      }
    )
    const tree = section.AiChatSection()
    const cooldownInput = findVNodes(tree, ({ props }) => props.id === 'aiChatSttCooldownSec')[0]
    expect(cooldownInput?.props.disabled).toBe(true)
  })
})
