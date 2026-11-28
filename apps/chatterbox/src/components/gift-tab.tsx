import { useSignal } from '@preact/signals'
import { cn } from 'cn'
import { useEffect, useRef } from 'preact/hooks'

import type { LiveEventScope, StoredSuperChat } from '../lib/live-event-db'

import { appendLog } from '../lib/log'
import { activeTab, cachedRoomId, dialogOpen, optimizeLayout, superChatHideRead } from '../lib/store'
import {
  countSuperChats,
  markSuperChats,
  purgeSuperChats,
  relaySuperChat,
  superChatListVersion,
  superChatStorageError,
  superChats,
  superChatsLoaded,
  superChatsSending,
  toggleSuperChatRead,
} from '../lib/superchats'
import { showConfirm } from './ui/alert-dialog'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { NativeSelect } from './ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { ScrollArea } from './ui/scroll-area'
import { ViewportList } from './ui/viewport-list'

const nf = new Intl.NumberFormat('zh-CN')
const DAY_MS = 86_400_000

// LAPLACE Chat's lite superchat tints, by its price brackets (CNY); below ¥50 is blue.
const TIER_TINTS = [
  [2000, 'bg-rose-500'],
  [1000, 'bg-red-500'],
  [500, 'bg-orange-500'],
  [100, 'bg-yellow-500'],
  [50, 'bg-green-500'],
] as const

function tierTint(price: number): string {
  return TIER_TINTS.find(([floor]) => price >= floor)?.[1] ?? 'bg-blue-500'
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `HH:mm` today, `MM-DD HH:mm` this year, else with the year. */
function formatTime(ts: number, now = new Date()): string {
  const d = new Date(ts)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return time
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return d.getFullYear() === now.getFullYear() ? `${date} ${time}` : `${d.getFullYear()}-${date} ${time}`
}

function SuperChatRow({ sc, sending }: { sc: StoredSuperChat; sending: boolean }) {
  const send = async () => {
    if (sc.sentAt !== null) {
      const again = await showConfirm({ title: '这条醒目留言已经发送过，要再发一次吗？', confirmText: '再发一次' })
      if (!again) return
    }
    await relaySuperChat(sc)
  }

  return (
    <div
      data-sc-id={sc.id}
      class={cn('flex flex-col gap-1 border-b border-ga2 py-1.5', sc.read && 'opacity-50 grayscale-[0.8]')}
      title='双击标为已读或未读'
    >
      <div class='flex items-center gap-1.5'>
        <span class='shrink-0 font-semibold text-rose-500 tabular-nums'>¥{nf.format(sc.price)}</span>
        <span class='min-w-0 flex-1 truncate'>{sc.uname || '匿名'}</span>
        {sc.deleted && <span class='shrink-0 text-[11px] text-danger'>已被删除</span>}
        {sc.sentAt !== null && (
          <span class='shrink-0 text-[11px] text-brand' title={`发送于 ${new Date(sc.sentAt).toLocaleString('zh-CN')}`}>
            ✓ 已发送
          </span>
        )}
        <time class='shrink-0 text-[11px] text-ga5 tabular-nums' title={new Date(sc.timestamp).toLocaleString('zh-CN')}>
          {formatTime(sc.timestamp)}
        </time>
        <Button
          size='sm'
          variant='outline'
          disabled={sending}
          title='用【】包裹后作为弹幕发送，超长自动分段'
          onClick={() => void send()}
        >
          {sending ? '发送中…' : '发送'}
        </Button>
      </div>
      <div
        class={cn(
          'rounded px-1.5 py-0.5 break-words whitespace-pre-wrap text-white',
          tierTint(sc.price),
          sc.price < 30 && 'opacity-60',
          sc.deleted && 'line-through'
        )}
      >
        {sc.message || '—'}
      </div>
    </div>
  )
}

const PURGE_AGES = [
  { value: 'any', label: '全部时间', days: null },
  { value: '3', label: '3 天前的', days: 3 },
  { value: '7', label: '7 天前的', days: 7 },
  { value: '30', label: '30 天前的', days: 30 },
] as const

function SuperChatCleanup() {
  const open = useSignal(false)
  const allRooms = useSignal(false)
  const age = useSignal<string>('any')
  const count = useSignal<number | null>(null)
  const busy = useSignal(false)
  const room = cachedRoomId.value

  const scope = (): LiveEventScope | null => {
    if (!allRooms.value && room === null) return null
    const days = PURGE_AGES.find(option => option.value === age.value)?.days ?? null
    return {
      roomId: allRooms.value || room === null ? undefined : room,
      before: days === null ? undefined : Date.now() - days * DAY_MS,
    }
  }

  // Recount whenever the scope or the list changes while open.
  useEffect(() => {
    if (!open.value) return
    const target = scope()
    let stale = false
    count.value = target ? null : 0
    if (!target) return
    countSuperChats(target).then(
      n => {
        if (!stale) count.value = n
      },
      () => {
        if (!stale) count.value = 0
      }
    )
    return () => {
      stale = true
    }
  }, [open.value, allRooms.value, age.value, room, superChats.value])

  const purge = async () => {
    const target = scope()
    if (!target) return
    busy.value = true
    try {
      await purgeSuperChats(target)
      open.value = false
    } catch (err) {
      appendLog(`❌ 清理醒目留言记录失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      busy.value = false
    }
  }

  return (
    <Popover
      open={open.value}
      onOpenChange={next => {
        open.value = next
      }}
    >
      <PopoverTrigger>
        <Button size='sm' variant='outline' title='删除保存在本浏览器的醒目留言记录'>
          清理
        </Button>
      </PopoverTrigger>
      <PopoverContent side='bottom' align='end' className='flex w-56 flex-col gap-2 p-2 text-[13px]'>
        <div class='font-bold'>清理醒目留言记录</div>
        <div class='text-[11px] text-ga6'>记录只保存在本浏览器，删除后无法恢复</div>
        <label htmlFor='superChatPurgeRooms' class='flex items-center justify-between gap-2'>
          范围
          <NativeSelect
            id='superChatPurgeRooms'
            value={allRooms.value ? 'all' : 'room'}
            onChange={e => {
              allRooms.value = e.currentTarget.value === 'all'
            }}
          >
            <option value='room'>当前直播间</option>
            <option value='all'>所有直播间</option>
          </NativeSelect>
        </label>
        <label htmlFor='superChatPurgeAge' class='flex items-center justify-between gap-2'>
          时间
          <NativeSelect
            id='superChatPurgeAge'
            value={age.value}
            onChange={e => {
              age.value = e.currentTarget.value
            }}
          >
            {PURGE_AGES.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <Button variant='destructive' disabled={busy.value || !count.value} onClick={() => void purge()}>
          {busy.value ? '删除中…' : count.value === null ? '统计中…' : `删除 ${nf.format(count.value)} 条`}
        </Button>
      </PopoverContent>
    </Popover>
  )
}

function ListMessage({ children }: { children: string }) {
  return <div class='py-6 text-center text-ga5'>{children}</div>
}

/** Delegated so rows stay handler-free; the send button keeps its own double clicks. */
function rowIdOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element) || target.closest('button')) return null
  const row = target.closest('[data-sc-id]')
  return row instanceof HTMLElement ? (row.dataset.scId ?? null) : null
}

/** 礼物 tab: this room's 醒目留言 kept in IndexedDB, with read marks, cleanup and one-click 【】 relay. */
export function GiftTab() {
  const viewportRef = useRef<HTMLDivElement>(null)
  // The list polls layout every frame, so it only mounts while someone can see it.
  const visible = dialogOpen.value && activeTab.value === 'gift'
  const all = superChats.value
  const hideRead = superChatHideRead.value
  const shown = hideRead ? all.filter(sc => !sc.read) : all
  const unreadIds = all.filter(sc => !sc.read).map(sc => sc.id)
  const totalPrice = all.reduce((sum, sc) => sum + (sc.deleted ? 0 : sc.price), 0)
  const sending = superChatsSending.value
  const optimized = optimizeLayout.value
  const storageError = superChatStorageError.value

  return (
    <div class={cn('flex flex-col gap-1.5 pt-1 pb-1.5', optimized && 'h-full min-h-0')}>
      <div class='flex flex-wrap items-center gap-x-2 gap-y-1'>
        <span class='font-bold'>醒目留言</span>
        <span class='text-[11px] text-ga6 tabular-nums'>
          {all.length} 条 · 未读 {unreadIds.length} · ¥{nf.format(totalPrice)}
        </span>
        <div class='ml-auto flex items-center gap-1.5'>
          <Checkbox
            id='superChatHideRead'
            checked={hideRead}
            onInput={e => {
              superChatHideRead.value = e.currentTarget.checked
            }}
            label='隐藏已读'
          />
          <Button
            size='sm'
            variant='outline'
            disabled={unreadIds.length === 0}
            title='把本直播间的醒目留言全部标为已读'
            onClick={() => markSuperChats(unreadIds, { read: true })}
          >
            全部已读
          </Button>
          <SuperChatCleanup />
        </div>
      </div>

      {storageError !== null && (
        <div class='text-[11px] text-danger'>无法写入浏览器数据库（{storageError}），记录只保留到刷新页面</div>
      )}

      <ScrollArea
        ref={viewportRef}
        // Bleeds to the dialog edge like the 烂梗库 list; fills the tab in 优化布局, else a capped box.
        className={cn('-mx-2.5 px-2.5', optimized ? 'min-h-0 flex-1' : 'max-h-[min(480px,60vh)]')}
        // A double click would otherwise also select a word.
        onMouseDown={e => {
          if (e.detail > 1 && rowIdOf(e.target) !== null) e.preventDefault()
        }}
        onDblClick={e => {
          const id = rowIdOf(e.target)
          if (id !== null) toggleSuperChatRead(id)
        }}
      >
        {!superChatsLoaded.value ? (
          <ListMessage>加载中…</ListMessage>
        ) : shown.length === 0 ? (
          <ListMessage>
            {all.length === 0 ? '本直播间收到的醒目留言会记录在这里，双击可标为已读' : '醒目留言都已读'}
          </ListMessage>
        ) : (
          visible && (
            <ViewportList
              // A new filter or a re-read list makes cached row heights stale, which can blank the view; start fresh.
              key={`${hideRead}:${superChatListVersion.value}`}
              items={shown}
              viewportRef={viewportRef}
              overscan={4}
            >
              {sc => <SuperChatRow key={sc.id} sc={sc} sending={sending.has(sc.id)} />}
            </ViewportList>
          )
        )}
      </ScrollArea>
    </div>
  )
}
