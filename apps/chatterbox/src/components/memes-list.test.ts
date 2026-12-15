import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import type { LaplaceInternal } from '@laplace.live/internal'
import { type Signal, signal } from '@preact/signals'

import * as constants from '../lib/const'
import * as utils from '../lib/utils'
import { loadWithMocks } from '../testing/load-with-mocks'
import { findVNodes } from '../testing/vnodes'

type Meme = LaplaceInternal.HTTPS.Workers.MemeWithUser
type Tag = Meme['tags'][number]

function tag(id: number, color: string | null): Tag {
  return { id, name: `标签${id}`, color, emoji: null, icon: null, description: null, count: 1 }
}

afterEach(() => {
  mock.restore()
})

/** Each tag's background once the list has loaded a meme carrying `tags` from the server. */
async function tagBackgrounds(tags: Tag[]): Promise<unknown[]> {
  const meme: Meme = {
    id: 1,
    uid: 2,
    content: '烂梗',
    tags,
    copyCount: 0,
    lastCopiedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    username: null,
    avatar: null,
    room: 42,
  }
  spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [meme], total: 1 }))

  // Signals keep their state by call order across renders, as Preact's hooks do.
  const hooks: Signal<unknown>[] = []
  let hook = 0
  const effects: (() => unknown)[] = []
  const Stub = () => null
  const list = await loadWithMocks<typeof import('./memes-list')>(new URL('./memes-list.tsx', import.meta.url), {
    '@preact/signals': { useSignal: (value: unknown) => (hooks[hook++] ??= signal(value)) },
    'preact/hooks': {
      useEffect: (effect: () => unknown) => void effects.push(effect),
      useLayoutEffect: () => {},
      useRef: (current: unknown) => ({ current }),
    },
    '../lib/api': { ensureRoomId: async () => 42 },
    '../lib/const': constants,
    '../lib/log': { appendLog: () => {} },
    '../lib/normal-send': { runManualSend: async () => {} },
    '../lib/replacement': { applyReplacements: (text: string) => text },
    '../lib/send-queue': { enqueueDanmaku: async () => ({}), SendPriority: {} },
    '../lib/store': {
      cachedStreamerUid: signal(null),
      danmakuMaxUnits: signal(40),
      memesEnabled: signal(true),
      memesPanelOpen: signal(true),
      msgSendInterval: signal(1),
    },
    '../lib/utils': utils,
    './ui/accordion': { AccordionItem: Stub, AccordionTrigger: Stub },
    './ui/button': { Button: Stub },
    './ui/checkbox': { Checkbox: Stub },
    './ui/input': { Input: Stub },
    './ui/native-select': { NativeSelect: Stub },
    './ui/scroll-area': { ScrollArea: Stub },
    './ui/separator': { Separator: Stub },
  })
  const render = () => {
    hook = 0
    return list.MemesList()
  }

  render()
  const stopReloading = effects[0]?.()
  await Bun.sleep(0)
  if (typeof stopReloading === 'function') stopReloading()

  return findVNodes(render(), ({ props }) => props.meme !== undefined).flatMap(row => {
    if (typeof row.type !== 'function') return []
    return findVNodes(row.type(row.props), ({ props }) => String(props.title).startsWith('按「')).map(({ props }) =>
      utils.isRecord(props.style) ? props.style.background : undefined
    )
  })
}

test('a tag with an empty or missing colour falls back to grey', async () => {
  expect(await tagBackgrounds([tag(1, ''), tag(2, null), tag(3, 'red')])).toEqual(['#888', '#888', '#ef4444'])
})
