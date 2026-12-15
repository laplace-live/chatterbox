import type { LaplaceInternal } from '@laplace.live/internal'
import { useSignal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'

import { ensureRoomId } from '../lib/api'
import { BASE_URL } from '../lib/const'
import { appendLog } from '../lib/log'
import { runManualSend } from '../lib/normal-send'
import { applyReplacements } from '../lib/replacement'
import { enqueueDanmaku, SendPriority } from '../lib/send-queue'
import { cachedStreamerUid, danmakuMaxUnits, memesEnabled, memesPanelOpen, msgSendInterval } from '../lib/store'
import { buildMemeContributeUrl, errorMessage, processDanmakuMessages } from '../lib/utils'
import { AccordionItem, AccordionTrigger } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { NativeSelect } from './ui/native-select'
import { ScrollArea } from './ui/scroll-area'
import { Separator } from './ui/separator'

type MemeSortBy = NonNullable<LaplaceInternal.HTTPS.Workers.MemeListQuery['sortBy']>

const MEME_SORT_LABELS: Record<MemeSortBy, string> = {
  lastCopiedAt: '最近使用',
  copyCount: '最多复制',
  createdAt: '最新添加',
}
const isMemeSortBy = (v: string): v is MemeSortBy => Object.hasOwn(MEME_SORT_LABELS, v)

const TAG_COLORS: Record<string, string> = {
  red: '#ef4444',
  yellow: '#eab308',
  fuchsia: '#d946ef',
  emerald: '#10b981',
  blue: '#3b82f6',
  orange: '#f97316',
  purple: '#a855f7',
  pink: '#ec4899',
  cyan: '#06b6d4',
  green: '#22c55e',
}

function sortMemes(memes: LaplaceInternal.HTTPS.Workers.MemeWithUser[], sortBy: MemeSortBy): void {
  memes.sort((a, b) => {
    if (sortBy === 'lastCopiedAt') {
      if (a.lastCopiedAt === null && b.lastCopiedAt === null) return 0
      if (a.lastCopiedAt === null) return 1
      if (b.lastCopiedAt === null) return -1
      return b.lastCopiedAt.localeCompare(a.lastCopiedAt)
    }
    if (sortBy === 'copyCount') return b.copyCount - a.copyCount
    return b.createdAt.localeCompare(a.createdAt)
  })
}

async function fetchMemes(roomId: number, sortBy: MemeSortBy): Promise<LaplaceInternal.HTTPS.Workers.MemeWithUser[]> {
  const resp = await fetch(`${BASE_URL.LAPLACE_MEMES}?roomId=${roomId}&sortBy=${sortBy}&sort=desc`)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${resp.statusText}`)
  const json: LaplaceInternal.HTTPS.Workers.MemeListResponse = await resp.json()
  const data = json.data ?? []
  sortMemes(data, sortBy)
  return data
}

async function reportMemeCopy(memeId: number): Promise<number | null> {
  try {
    const resp = await fetch(`${BASE_URL.LAPLACE_MEME_COPY}/${memeId}`, { method: 'POST' })
    if (!resp.ok) return null
    const json: LaplaceInternal.HTTPS.Workers.MemeCopyResponse = await resp.json()
    return json.copyCount
  } catch {
    return null
  }
}

function MemeItem({
  meme,
  onCopied,
  onTagClick,
}: {
  meme: LaplaceInternal.HTTPS.Workers.MemeWithUser
  onCopied: (id: number) => Promise<void>
  onTagClick: (tagName: string) => void
}) {
  const copyLabel = useSignal('复制')

  const handleSend = () =>
    runManualSend(async (roomId, csrfToken) => {
      const processed = applyReplacements(meme.content)
      const wasReplaced = meme.content !== processed
      const segments = processDanmakuMessages(processed, danmakuMaxUnits.value)
      const total = segments.length

      for (const [i, segment] of segments.entries()) {
        const result = await enqueueDanmaku(segment, roomId, csrfToken, SendPriority.MANUAL, 'meme')
        const label = total > 1 ? `烂梗 [${i + 1}/${total}]` : '烂梗'
        const display = wasReplaced && total === 1 ? `${meme.content} → ${segment}` : segment

        appendLog(result, label, display)

        if (i < total - 1) await new Promise(r => setTimeout(r, msgSendInterval.value * 1000))
      }

      await onCopied(meme.id)
    })

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(meme.content)
    } catch {
      alert(`复制失败，请手动复制：${meme.content}`)
      return
    }
    copyLabel.value = '已复制'
    setTimeout(() => {
      copyLabel.value = '复制'
    }, 1500)
    await onCopied(meme.id)
  }

  return (
    <div data-meme-id={meme.id} class='relative flex items-start gap-[.4em] py-[.4em]'>
      <Separator className='absolute bottom-0 left-0' />
      <div class='min-w-0 flex-1'>
        {meme.tags.length > 0 && (
          <div class='mb-[.2em] flex flex-wrap gap-[.2em]'>
            {meme.tags.map(tag => {
              const bgColor = tag.color && Object.hasOwn(TAG_COLORS, tag.color) ? TAG_COLORS[tag.color] : '#888'
              return (
                <Button
                  type='button'
                  key={tag.id}
                  onClick={() => onTagClick(tag.name)}
                  title={`按「${tag.name}」筛选`}
                  variant='ghost'
                  className='px-1! py-0! text-sm text-white'
                  // Data-driven per-meme color can't be a static class (UnoCSS can't safelist every value).
                  style={{ background: bgColor }}
                >
                  {tag.emoji ?? ''}
                  {tag.name}
                </Button>
              )
            })}
          </div>
        )}
        <Button
          type='button'
          onClick={() => void handleSend()}
          title='点击发送'
          variant='ghost'
          className='p-0 text-left whitespace-pre-wrap hover:text-brand'
        >
          {meme.content}
        </Button>
      </div>
      <div class='flex shrink-0 flex-col items-center gap-[.15em]'>
        <Button size='sm' variant='outline' title='复制到剪贴板' onClick={() => void handleCopy()}>
          {copyLabel.value}
        </Button>
        {meme.copyCount > 0 && <span class='text-[10px] text-ga6'>{meme.copyCount}次</span>}
      </div>
    </div>
  )
}

const MEME_RELOAD_INTERVAL = 5 * 60_000

export function MemesList() {
  const memes = useSignal<LaplaceInternal.HTTPS.Workers.MemeWithUser[]>([])
  const sortBy = useSignal<MemeSortBy>('lastCopiedAt')
  const filterText = useSignal('')
  const status = useSignal('')
  const isError = useSignal(false)
  const loading = useSignal(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const prevRectsRef = useRef<Map<number, DOMRect>>(new Map())

  const capturePositions = () => {
    const el = containerRef.current
    if (!el) return
    const map = new Map<number, DOMRect>()
    for (const child of el.children) {
      if (!(child instanceof HTMLElement)) continue
      const id = Number(child.dataset.memeId)
      if (!Number.isNaN(id)) map.set(id, child.getBoundingClientRect())
    }
    prevRectsRef.current = map
  }

  const loadMemes = async ({ silent = false }: { silent?: boolean } = {}) => {
    // Hard gate against stale timers that slip past the effect-level guard.
    if (!memesEnabled.value) return
    if (!silent) loading.value = true
    isError.value = false

    try {
      const roomId = await ensureRoomId()
      const data = await fetchMemes(roomId, sortBy.peek())

      if (data.length === 0) {
        memes.value = []
        status.value = '暂无烂梗'
        return
      }

      if (memes.peek().length > 0) capturePositions()
      status.value = `${data.length} 条`
      memes.value = data
    } catch (err) {
      status.value = `加载失败: ${errorMessage(err)}`
      isError.value = true
    } finally {
      if (!silent) loading.value = false
    }
  }

  useLayoutEffect(() => {
    const el = containerRef.current
    const old = prevRectsRef.current
    if (!el || old.size === 0) return
    prevRectsRef.current = new Map()

    for (const node of el.children) {
      if (!(node instanceof HTMLElement)) continue
      const id = Number(node.dataset.memeId)
      const prev = old.get(id)
      if (!prev) continue

      const curr = node.getBoundingClientRect()
      const dy = prev.top - curr.top
      if (Math.abs(dy) < 1) continue

      for (const anim of node.getAnimations()) anim.cancel()

      node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], {
        duration: 300,
        easing: 'ease',
      })
    }
  }, [memes.value])

  // Report a copy or send, then re-sort optimistically instead of waiting for the next poll.
  const recordCopy = async (id: number) => {
    const count = await reportMemeCopy(id)
    if (count === null) return
    capturePositions()
    const now = new Date().toISOString()
    const updated = memes.value.map(m => (m.id === id ? { ...m, copyCount: count, lastCopiedAt: now } : m))
    sortMemes(updated, sortBy.peek())
    memes.value = updated
  }

  const handleTagClick = (tagName: string) => {
    filterText.value = filterText.peek() === tagName ? '' : tagName
  }

  useEffect(() => {
    // Disabling clears the list and skips fetch + timer so network activity stops immediately.
    if (!memesEnabled.value) {
      memes.value = []
      status.value = '已禁用'
      isError.value = false
      return
    }
    void loadMemes()
    const timer = setInterval(() => void loadMemes({ silent: true }), MEME_RELOAD_INTERVAL)
    return () => clearInterval(timer)
  }, [sortBy.value, memesEnabled.value])

  const q = filterText.value.trim().toLowerCase()

  return (
    <>
      <AccordionItem
        open={memesPanelOpen.value}
        onOpenChange={v => {
          memesPanelOpen.value = v
        }}
      >
        <AccordionTrigger>烂梗库</AccordionTrigger>
      </AccordionItem>
      {memesPanelOpen.value && (
        <>
          <div class='my-2 flex flex-wrap items-center gap-x-2'>
            <Checkbox id='memesEnabled' bind={memesEnabled} title='开启后才会向云端发起请求' label='开启烂梗库' />
            <NativeSelect
              value={sortBy.value}
              disabled={!memesEnabled.value}
              onChange={e => {
                const v = e.currentTarget.value
                if (isMemeSortBy(v)) sortBy.value = v
              }}
            >
              {Object.entries(MEME_SORT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
            <Button
              variant='outline'
              size='sm'
              disabled={loading.value || !memesEnabled.value}
              onClick={() => void loadMemes()}
            >
              {loading.value ? '加载中…' : '刷新'}
            </Button>
            <span class={isError.value ? 'text-[#f44]' : 'text-ga6'}>{status.value}</span>
            <a
              href={buildMemeContributeUrl(cachedStreamerUid.value)}
              target='_blank'
              rel='noopener'
              class='text-link no-underline'
            >
              贡献烂梗
            </a>
          </div>
          {memes.value.length > 0 && (
            <Input
              type='text'
              placeholder='筛选烂梗…'
              value={filterText.value}
              onInput={e => {
                filterText.value = e.currentTarget.value
              }}
              className='mb-2 w-full'
            />
          )}
          <ScrollArea
            ref={containerRef}
            // Negative margin + inner padding bleeds the scroll area to the dialog edge; fixed max-height (not flex-1) stops it hogging the scrollable tab.
            className='-mx-2.5 max-h-60 px-2.5'
          >
            {memes.value
              .filter(
                m => !q || m.content.toLowerCase().includes(q) || m.tags.some(t => t.name.toLowerCase().includes(q))
              )
              .map(meme => (
                <MemeItem key={meme.id} meme={meme} onCopied={recordCopy} onTagClick={handleTagClick} />
              ))}
          </ScrollArea>
        </>
      )}
    </>
  )
}
