import type { Toast } from '@laplace.live/chat-sdk'
import { computed, type Signal, signal, useSignal } from '@preact/signals'
import { IconChevronDown, IconDots, IconHelp, IconTrash } from '@tabler/icons-preact'
import { cn } from 'cn'
import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'

import { formatDateTime, zonedTimes } from '../lib/display-time'
import {
  LIVE_EVENT_KIND,
  type LiveEventKind,
  type LiveEventScope,
  type StoredDraw,
  type StoredLiveEvent,
  type StoredSuperChat,
  winnersOf,
} from '../lib/live-event-db'
import { type LiveEventRow, toRows } from '../lib/live-event-rows'
import { compileLiveEventSearch } from '../lib/live-event-search'
import {
  countLiveEvents,
  liveEventListVersion,
  liveEventStorageError,
  liveEvents,
  liveEventsLoaded,
  markLiveEvents,
  purgeLiveEvents,
  relaySuperChat,
  superChatsSending,
} from '../lib/live-events'
import { appendLog } from '../lib/log'
import { formatRelativeTime, timeFromNow } from '../lib/relative-time'
import {
  activeTab,
  cachedRoomId,
  dialogOpen,
  giftTabAutoMarkRead,
  giftTabGiftFilterByPrice,
  giftTabHiddenKinds,
  giftTabHideRead,
  giftTabSortByPrice,
  giftTabSortReverse,
  liveEventRecordingEnabled,
  optimizeLayout,
} from '../lib/store'
import { errorMessage } from '../lib/utils'
import { showConfirm } from './ui/alert-dialog'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect } from './ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { ScrollArea } from './ui/scroll-area'
import { Tooltip } from './ui/tooltip'
import { ViewportList } from './ui/viewport-list'
import { type MenuUser, UserMenu } from './user-menu'

const nf = new Intl.NumberFormat('zh-CN')
const DAY_MS = 86_400_000

const KINDS: readonly { id: LiveEventKind; label: string }[] = [
  { id: 'superchat', label: '醒目留言' },
  { id: 'gift', label: '礼物' },
  { id: 'toast', label: '大航海' },
  { id: 'red-envelope', label: '红包' },
  { id: 'lottery', label: '天选' },
]

/** Drives the relative times; ticks only while the list is on screen. */
const now = signal(Date.now())
/** The result whose winners are showing, and the button they hang from. */
const openWinners = signal<{ draw: StoredDraw; anchor: HTMLElement } | null>(null)
/** The user whose menu is showing, when their event was sent, and the name it hangs from. */
const openUser = signal<{ user: MenuUser; at?: number; anchor: HTMLElement } | null>(null)
/** Whether a press begun while the user menu was open is still down. */
const pressing = signal(false)

/** Sets {@link pressing} until the press has clicked, or for 1 s if its mouseup never comes, as after a drag. */
function trackPress(): void {
  pressing.value = true
  const release = () => {
    clearTimeout(timer)
    window.removeEventListener('mouseup', release, true)
    // The click follows its mouseup.
    setTimeout(() => {
      pressing.value = false
    })
  }
  const timer = setTimeout(release, 1000)
  window.addEventListener('mouseup', release, true)
}

// Kept for the page's life; the kind filter is what persists.
const query = signal('')
const matcher = computed(() => compileLiveEventSearch(query.value))
const rows = computed(() => toRows(liveEvents.value))
/** Whether the room has records at all; a boolean, so each new one doesn't re-render a hidden tab. */
const hasRecords = computed(() => liveEvents.value.length > 0)
/** Rows passing the search, read and gift price filters, before the kind filter, so each kind can show its count. */
const matched = computed(() => {
  const match = matcher.value
  const hideRead = giftTabHideRead.value
  const giftFloor = giftTabGiftFilterByPrice.value
  return rows.value.filter(
    ({ event }) =>
      !(hideRead && event.read) &&
      // A combo goes by its total, the price its row shows.
      !(event.type === 'gift' && priceOf(event) <= giftFloor) &&
      (match === null || match(event))
  )
})
const shown = computed(() => {
  const hidden = new Set(giftTabHiddenKinds.value)
  const kept = matched.value.filter(({ event }) => !hidden.has(LIVE_EVENT_KIND[event.type]))
  // Stable, so equal prices stay newest first, as in LAPLACE Chat.
  if (giftTabSortByPrice.value) kept.sort((a, b) => priceOf(b.event) - priceOf(a.event))
  return giftTabSortReverse.value ? kept.reverse() : kept
})
/** Every input of {@link matched} and {@link shown}, plus re-reads; the list remounts when it changes. */
const listKey = computed(() =>
  [
    giftTabHideRead.value,
    giftTabSortReverse.value,
    giftTabSortByPrice.value,
    giftTabGiftFilterByPrice.value,
    giftTabHiddenKinds.value.join(),
    query.value,
    liveEventListVersion.value,
  ].join(':')
)

function toggleRead(id: string): void {
  const row = shown.peek().find(item => item.event.id === id)
  if (row) markLiveEvents(row.ids, { read: !row.event.read })
}

function toggleKind(kind: LiveEventKind): void {
  const hidden = giftTabHiddenKinds.peek()
  giftTabHiddenKinds.value = hidden.includes(kind) ? hidden.filter(id => id !== kind) : [...hidden, kind]
}

/** CNY B站 charged, if any; deleted 醒目留言 count for nothing. */
function priceOf(event: StoredLiveEvent): number {
  if (event.deleted || !('priceNormalized' in event)) return 0
  return event.priceNormalized
}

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

// 总督, 提督, 舰长.
const GUARD_TINTS: Record<number, string> = { 1: 'bg-rose-500', 2: 'bg-purple-500', 3: 'bg-sky-500' }

function guardText(toast: Toast): string {
  const action = toast.message.includes('续费') ? '续费' : '开通'
  // 盲盒 carry their days in the unit (`*8天`).
  const days = /\d+天/.exec(toast.toastAmountUnit)?.[0]
  const unit = toast.toastAmountUnit === '月' ? '个月' : toast.toastAmountUnit
  const amount = days ? ` ×${days}` : toast.toastAmount > 1 ? ` ×${toast.toastAmount}${unit}` : ''
  return `${action}${toast.toastName}${amount}`
}

function Icon({ src, title }: { src: string; title?: string }) {
  return src ? <img src={src} alt='' title={title} loading='lazy' class='size-4 shrink-0 object-contain' /> : null
}

interface Described {
  /** Names the event in place of its sender. */
  label?: string
  what: ComponentChildren
  hint?: string
}

/** What happened, for every kind but 醒目留言. */
function describe(event: Exclude<StoredLiveEvent, StoredSuperChat>): Described {
  switch (event.type) {
    case 'gift': {
      const blind = event.blindGift
      return {
        what: (
          <>
            <Icon src={event.giftIcon} />
            <span class='truncate'>
              {blind ? `${blind.original_gift_name} ${blind.gift_action} ` : ''}
              {event.giftName}
              {event.giftAmount > 1 && ` ×${nf.format(event.giftAmount)}`}
            </span>
          </>
        ),
      }
    }
    case 'toast':
      return {
        what: (
          <span class={cn('truncate rounded px-1 text-white', GUARD_TINTS[event.toastType] ?? GUARD_TINTS[3])}>
            {guardText(event)}
          </span>
        ),
      }
    case 'red-envelope-start':
      return {
        what: (
          <>
            <span class='shrink-0'>红包</span>
            {event.list.map(award => (
              <span key={award.gift_id} class='inline-flex shrink-0 items-center text-ga6'>
                <Icon src={award.gift_pic} title={award.gift_name} />×{award.num}
              </span>
            ))}
          </>
        ),
        hint: event.message ? `参与弹幕：${event.message}` : undefined,
      }
    case 'red-envelope-result':
      return { label: '红包结果', what: <WinnersButton event={event} /> }
    case 'lottery-start':
      return {
        label: '天选时刻',
        what: <span class='truncate'>{`${event.rewardName}${event.rewardNum > 1 ? ` ×${event.rewardNum}` : ''}`}</span>,
        hint: [event.requirement, event.messageToJoin && `参与弹幕：${event.messageToJoin}`].filter(Boolean).join('\n'),
      }
    case 'lottery-result':
      return {
        label: '天选结果',
        what: (
          <>
            <span class='truncate'>{event.rewardName}</span>
            <span class='shrink-0 text-ga5'>·</span>
            <WinnersButton event={event} />
          </>
        ),
      }
  }
}

/** A sender's or winner's name, opening their {@link UserMenu}; uid 0 means unknown, so it has none. */
function UserName({ user, at }: { user: MenuUser; at?: number }) {
  const ref = useRef<HTMLButtonElement>(null)
  const label = user.name || '匿名'
  if (user.uid === 0) return <>{label}</>
  const open = openUser.value?.anchor === ref.current
  return (
    <button
      ref={ref}
      type='button'
      aria-haspopup='menu'
      aria-expanded={open}
      class={cn(
        'block max-w-full cursor-pointer truncate border-none bg-transparent p-0 text-left text-inherit',
        'transition-colors hover:text-brand',
        open && 'text-brand'
      )}
      onClick={e => {
        openUser.value = open ? null : { user, at, anchor: e.currentTarget }
      }}
    >
      {label}
    </button>
  )
}

/** The sender of a row's event. */
function Sender({ event }: { event: StoredLiveEvent }) {
  const { uid, username: name, timestampNormalized: at } = event
  return <UserName user={{ uid, name, avatar: 'avatar' in event ? event.avatar : undefined }} at={at} />
}

function Price({ value }: { value: number }) {
  return value > 0 ? <span class='shrink-0 font-semibold text-rose-500 tabular-nums'>¥{nf.format(value)}</span> : null
}

const TOGGLE_READ_HINT = '双击标为已读或未读'

/** A list row; {@link rowIdOf} finds it by `data-event-id` to toggle its read mark on a double click. */
function Row({
  event,
  hint,
  className,
  children,
}: {
  event: StoredLiveEvent
  hint?: string
  className: string
  children: ComponentChildren
}) {
  return (
    <div
      data-event-id={event.id}
      class={cn('border-b border-ga2 py-1.5', className, event.read && 'opacity-50 grayscale-[0.8]')}
      title={hint ? `${hint}\n${TOGGLE_READ_HINT}` : TOGGLE_READ_HINT}
    >
      {children}
    </div>
  )
}

/** How long ago, as LAPLACE Chat lists it, after the date if `dated`; hovering shows the exact time. */
function Time({ at, dated = false }: { at: number; dated?: boolean }) {
  return (
    <Tooltip content={<TimeDetails at={at} />} align={dated ? 'start' : 'end'}>
      <time class='shrink-0 text-[11px] text-ga5 tabular-nums'>
        {dated && `${formatDateTime(at, { year: 'numeric', month: '2-digit', day: '2-digit' })} · `}
        {timeFromNow(at, now.value)}
      </time>
    </Tooltip>
  )
}

/** LAPLACE Chat's timestamp tooltip: the elapsed time to the minute or second, then the clock per time zone. */
function TimeDetails({ at }: { at: number }) {
  return (
    <div class='grid grid-cols-[auto_auto_auto] items-center gap-x-2 gap-y-1 whitespace-nowrap tabular-nums'>
      <div class='col-span-3 text-[11px] text-ga6'>{formatRelativeTime(at, now.value)}</div>
      {zonedTimes(at).map(({ zone, date, time }) => (
        <Fragment key={zone}>
          <span class='rounded bg-ga2 px-1 text-center font-mono text-[11px] text-ga6'>{zone}</span>
          <span>{date}</span>
          <span class='pl-1 font-mono'>{time}</span>
        </Fragment>
      ))}
    </div>
  )
}

function WinnersButton({ event }: { event: StoredDraw }) {
  const count = event.list.length
  if (count === 0) return <span class='shrink-0'>无人中奖</span>
  const open = openWinners.value?.draw.id === event.id
  return (
    <button
      type='button'
      aria-haspopup='dialog'
      aria-expanded={open}
      class={cn(
        'inline-flex shrink-0 cursor-pointer items-center gap-0.5 border-none bg-transparent p-0 text-inherit',
        'transition-colors hover:text-brand',
        open && 'text-brand'
      )}
      onClick={e => {
        openWinners.value = open ? null : { draw: event, anchor: e.currentTarget }
      }}
    >
      {nf.format(count)} 人中奖
      <IconChevronDown size={12} aria-hidden='true' />
    </button>
  )
}

/** What {@link openWinners} and {@link openUser} show, outside the list so its fade and read rows' dimming skip it. */
function RowPopovers() {
  const target = openWinners.value
  const menu = openUser.value
  return (
    <Popover
      className='absolute'
      open={target !== null}
      onOpenChange={next => {
        if (!next) openWinners.value = null
      }}
      anchor={target?.anchor ?? null}
    >
      <PopoverContent className='flex max-w-60 min-w-32 flex-col p-1 text-[13px]'>
        {(target ? winnersOf(target.draw) : []).map((user, i) => (
          <div key={`${user.uid}:${i}`} class='truncate rounded px-1.5 py-0.5 hover:bg-ga1s'>
            <UserName user={user} />
          </div>
        ))}
      </PopoverContent>
      {/* In here because a winner's menu hangs from the winners. */}
      <UserMenu
        target={menu}
        time={menu?.at && <Time at={menu.at} dated />}
        onFilter={uid => {
          query.value = `uid:${uid}`
          openWinners.value = null
        }}
        onClose={() => {
          openUser.value = null
        }}
      />
    </Popover>
  )
}

function EventRow({ event }: { event: Exclude<StoredLiveEvent, StoredSuperChat> }) {
  const { label, what, hint } = describe(event)
  return (
    <Row event={event} hint={hint} className='flex items-center gap-1.5'>
      <Price value={priceOf(event)} />
      <span class={cn('max-w-[40%] shrink-0 truncate', label && 'text-ga6')}>{label ?? <Sender event={event} />}</span>
      <span class='flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap'>{what}</span>
      <Time at={event.timestampNormalized} />
    </Row>
  )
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
    <Row event={sc} className='flex flex-col gap-1'>
      <div class='flex items-center gap-1.5'>
        <Price value={sc.priceNormalized} />
        <span class='min-w-0 flex-1 truncate'>
          <Sender event={sc} />
        </span>
        {sc.deleted && <span class='shrink-0 text-[11px] text-danger'>已被删除</span>}
        {sc.sentAt !== null && (
          <span class='shrink-0 text-[11px] text-brand' title={`发送于 ${formatDateTime(sc.sentAt)}`}>
            ✓ 已发送
          </span>
        )}
        <Time at={sc.timestampNormalized} />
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
          tierTint(sc.priceNormalized),
          sc.priceNormalized < 30 && 'opacity-60',
          sc.deleted && 'line-through'
        )}
      >
        {sc.message || '—'}
      </div>
    </Row>
  )
}

const PURGE_AGES = [
  { days: 0, label: '全部时间' },
  { days: 3, label: '3 天前的' },
  { days: 7, label: '7 天前的' },
  { days: 30, label: '30 天前的' },
] as const

function Cleanup() {
  const open = useSignal(false)
  const allRooms = useSignal(false)
  const ageDays = useSignal(0)
  const count = useSignal<number | null>(null)
  const busy = useSignal(false)
  const room = cachedRoomId.value

  const scope = (): LiveEventScope | null => {
    const before = ageDays.value > 0 ? Date.now() - ageDays.value * DAY_MS : undefined
    if (allRooms.value) return { before }
    return room === null ? null : { roomId: room, before }
  }

  // Recount whenever the scope or the list changes while open.
  useEffect(() => {
    if (!open.value) return
    const target = scope()
    let stale = false
    count.value = target ? null : 0
    if (!target) return
    countLiveEvents(target)
      .catch(() => 0)
      .then(n => {
        if (!stale) count.value = n
      })
    return () => {
      stale = true
    }
  }, [open.value, allRooms.value, ageDays.value, room, liveEvents.value])

  const purge = async () => {
    const target = scope()
    if (!target) return
    busy.value = true
    try {
      await purgeLiveEvents(target)
      open.value = false
    } catch (err) {
      appendLog(`❌ 清理礼物记录失败：${errorMessage(err)}`)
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
        <Button size='icon' variant='outline' title='清理记录' aria-label='清理记录'>
          <IconTrash size={14} aria-hidden='true' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='end' className='flex w-56 flex-col gap-2 p-2 text-[13px]'>
        <div class='font-bold'>清理礼物记录</div>
        <div class='text-[11px] text-ga6'>记录只保存在本浏览器，删除后无法恢复</div>
        <div class='flex items-center justify-between gap-2'>
          <Label htmlFor='giftPurgeRooms'>范围</Label>
          <NativeSelect
            id='giftPurgeRooms'
            value={allRooms.value ? 'all' : 'room'}
            onChange={e => {
              allRooms.value = e.currentTarget.value === 'all'
            }}
          >
            <option value='room'>当前直播间</option>
            <option value='all'>所有直播间</option>
          </NativeSelect>
        </div>
        <div class='flex items-center justify-between gap-2'>
          <Label htmlFor='giftPurgeAge'>时间</Label>
          <NativeSelect
            id='giftPurgeAge'
            value={ageDays.value}
            onChange={e => {
              ageDays.value = Number(e.currentTarget.value)
            }}
          >
            {PURGE_AGES.map(option => (
              <option key={option.days} value={option.days}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button variant='destructive' disabled={busy.value || !count.value} onClick={() => void purge()}>
          {busy.value ? '删除中…' : count.value === null ? '统计中…' : `删除 ${nf.format(count.value)} 条`}
        </Button>
      </PopoverContent>
    </Popover>
  )
}

const SEARCH_HELP = [
  ['关键词', '用户名、内容、粉丝牌'],
  ['-关键词', '排除'],
  ['uid:123,456', '指定用户'],
  ['price:>=30', '价格，也可写 <30、10..50'],
  ['type:sc,guard', 'sc 醒目留言 · gift 礼物 · guard 大航海 · red 红包 · lottery 天选'],
] as const

function SearchHelp() {
  const open = useSignal(false)
  return (
    <Popover
      open={open.value}
      onOpenChange={next => {
        open.value = next
      }}
    >
      <PopoverTrigger>
        <Button
          size='icon'
          variant='ghost'
          className='mr-0.5 size-5 text-ga5 shadow-none'
          title='搜索语法'
          aria-label='搜索语法'
        >
          <IconHelp size={14} aria-hidden='true' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='end' className='flex w-60 flex-col gap-1 p-2 text-[11px] text-ga6'>
        {SEARCH_HELP.map(([syntax, meaning]) => (
          <div key={syntax}>
            <code class='mr-1.5 font-mono text-brand'>{syntax}</code>
            {meaning}
          </div>
        ))}
        <div class='text-ga5'>空格分隔的条件需同时满足</div>
      </PopoverContent>
    </Popover>
  )
}

// A bordered box around a borderless Input, so an addon or button can sit inside the field.
const FIELD_SHELL =
  'flex h-6 items-center rounded border border-solid border-ga4 bg-bg1 transition focus-within:border-brand'
const FIELD_INPUT = 'h-full min-w-0 flex-1 border-none bg-transparent px-1.5'

// LAPLACE Chat's slider: up to a 舰长's ¥138, with its marks.
const GIFT_FLOOR_MAX = 138
const GIFT_FLOOR_MARKS = [1, 10, 30, 138] as const

const giftFloorLabel = (floor: number) => `隐藏金额 ≤ ¥${nf.format(floor)} 的礼物`

/** LAPLACE Chat's 隐藏金额 ≤ ¥n 的礼物: a CNY field and a slider for {@link giftTabGiftFilterByPrice}. */
function GiftPriceFilter() {
  const floor = giftTabGiftFilterByPrice.value
  // A string draft, as in 设置's 目标延迟, so a half-typed `1.` keeps its dot.
  const draft = useSignal(String(floor))
  const setFloor = (value: number) => {
    giftTabGiftFilterByPrice.value = Math.max(0, value || 0)
  }

  return (
    <div class='flex flex-col gap-1.5 px-2 pt-1.5 pb-1'>
      <Label htmlFor='giftPriceFilter'>{giftFloorLabel(floor)}</Label>
      <div class={FIELD_SHELL}>
        <span class='pl-1.5 text-ga5'>CN¥</span>
        <Input
          id='giftPriceFilter'
          type='number'
          min={0}
          value={draft.value}
          className={FIELD_INPUT}
          onInput={e => {
            draft.value = e.currentTarget.value
            if (!e.currentTarget.validity.badInput) setFloor(e.currentTarget.valueAsNumber)
          }}
          onBlur={() => {
            draft.value = String(giftTabGiftFilterByPrice.value)
          }}
        />
      </div>
      <input
        type='range'
        min={0}
        max={GIFT_FLOOR_MAX}
        value={Math.min(floor, GIFT_FLOOR_MAX)}
        list='giftPriceMarks'
        aria-label='隐藏金额上限'
        // A shade darker than brand: against brand itself Chrome draws the unfilled track dark instead of light.
        class='m-0 w-full cursor-pointer accent-[color-mix(in_srgb,var(--color-brand),black_15%)]'
        onInput={e => {
          setFloor(e.currentTarget.valueAsNumber)
          draft.value = e.currentTarget.value
        }}
      />
      <datalist id='giftPriceMarks'>
        {GIFT_FLOOR_MARKS.map(mark => (
          <option key={mark} value={mark} />
        ))}
      </datalist>
      {/* Under the ticks: native thumbs are 16px, so tick centers run 8px in from each end. The first label sits
          flush left so it doesn't run into 10. */}
      <div aria-hidden='true' class='relative h-3 text-[11px] leading-none text-ga5 tabular-nums'>
        {GIFT_FLOOR_MARKS.map((mark, i) => (
          <span
            key={mark}
            class={cn('absolute', i > 0 && '-translate-x-1/2')}
            style={{ left: i > 0 ? `calc(8px + (100% - 16px) * ${mark / GIFT_FLOOR_MAX})` : '0px' }}
          >
            {mark}
          </span>
        ))}
      </div>
    </div>
  )
}

function KindFilter() {
  const hidden = giftTabHiddenKinds.value
  const counts = new Map<LiveEventKind, number>()
  for (const { event } of matched.value) {
    const kind = LIVE_EVENT_KIND[event.type]
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return (
    <div class='flex flex-wrap gap-0.5'>
      {KINDS.map(kind => {
        const on = !hidden.includes(kind.id)
        const count = counts.get(kind.id) ?? 0
        return (
          <Button
            key={kind.id}
            size='sm'
            variant='ghost'
            aria-pressed={on}
            className={cn(
              'rounded-full px-2 text-[11px] shadow-none',
              on ? 'bg-brand/10 text-brand' : 'text-ga5 hover:bg-ga1s'
            )}
            onClick={() => toggleKind(kind.id)}
          >
            {kind.label}
            {count > 0 && <span class='tabular-nums opacity-70'>{nf.format(count)}</span>}
          </Button>
        )
      })}
    </div>
  )
}

function SettingCheckbox({ setting, children }: { setting: Signal<boolean>; children: string }) {
  return (
    <DropdownMenuCheckboxItem
      checked={setting.value}
      onCheckedChange={checked => {
        setting.value = checked
      }}
    >
      {children}
    </DropdownMenuCheckboxItem>
  )
}

/** Shown while recording is off in 设置, since events sent meanwhile can't be recovered later. */
function PausedNotice() {
  return (
    <div class='flex items-center gap-1.5 rounded bg-ga1 px-1.5 py-1 text-[11px] text-ga6'>
      <span class='min-w-0 flex-1'>已暂停记录，新的付费事件不会保存</span>
      <Button
        size='sm'
        variant='outline'
        className='shrink-0'
        title='所有直播间恢复记录，也可在「设置」中切换'
        onClick={() => {
          liveEventRecordingEnabled.value = true
        }}
      >
        恢复记录
      </Button>
    </div>
  )
}

function ListMessage({ children }: { children: string }) {
  return <div class='py-6 text-center text-ga5'>{children}</div>
}

/** Delegated so rows stay handler-free; buttons keep their own double clicks. */
function rowIdOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element) || target.closest('button')) return null
  const row = target.closest('[data-event-id]')
  return row instanceof HTMLElement ? (row.dataset.eventId ?? null) : null
}

/** 礼物 tab: this room's paid events kept in IndexedDB, with filters, search, read marks, cleanup and 【】 relay. */
export function GiftTab() {
  const viewportRef = useRef<HTMLDivElement>(null)
  const lastShown = useRef<{ list: readonly LiveEventRow[]; key: string }>({ list: [], key: '' })
  // The list polls layout and every capture rebuilds the rows, so while hidden it pauses on the rows last shown;
  // staying mounted keeps its scroll position for when it shows again.
  const visible = dialogOpen.value && activeTab.value === 'gift'
  // Shown again, those rows stay for one layout, so rows that arrived meanwhile go in under scroll anchoring.
  const resumed = useSignal(visible)
  useLayoutEffect(() => {
    if (visible) void viewportRef.current?.scrollTop
    resumed.value = visible
  }, [visible])
  // An open user menu also holds the list, so arrivals can't move its row, or scroll it out and close the menu; so
  // does the press that closes it, or the rows would shift from under its click.
  const menuOpen = openUser.value !== null
  if (visible && resumed.value && !menuOpen && !pressing.value) {
    lastShown.current = { list: shown.value, key: listKey.value }
  }
  const { list, key } = lastShown.current
  const unread = list.filter(row => !row.event.read)
  const totalPrice = list.reduce((sum, row) => sum + priceOf(row.event), 0)
  const sortByPrice = giftTabSortByPrice.value
  const giftFloor = giftTabGiftFilterByPrice.value
  const viewOptions = [
    giftTabHideRead.value && '已隐藏已读',
    giftTabSortReverse.value && '倒序',
    sortByPrice && '按价格排序',
    giftFloor > 0 && giftFloorLabel(giftFloor),
  ]
    .filter(Boolean)
    .join('、')
  const filtering = query.value.trim() !== '' || giftTabHiddenKinds.value.length > 0 || giftFloor > 0
  const sending = superChatsSending.value
  const optimized = optimizeLayout.value
  const storageError = liveEventStorageError.value
  const recording = liveEventRecordingEnabled.value

  useEffect(() => {
    if (!menuOpen) return
    // Capture, to run before the popover's own mousedown listener closes the menu.
    window.addEventListener('mousedown', trackPress, true)
    return () => window.removeEventListener('mousedown', trackPress, true)
  }, [menuOpen])

  useEffect(() => {
    if (!visible) return
    now.value = Date.now()
    const timer = setInterval(() => {
      now.value = Date.now()
    }, 1000)
    return () => clearInterval(timer)
  }, [visible])

  return (
    <div class={cn('flex flex-col gap-1.5 pt-1 pb-1.5', optimized && 'h-full min-h-0')}>
      <div class='flex flex-wrap items-center gap-1'>
        <div class={cn(FIELD_SHELL, 'min-w-24 flex-1')}>
          <Input
            type='search'
            className={FIELD_INPUT}
            placeholder='搜索用户名、内容…'
            aria-label='搜索记录'
            value={query.value}
            onInput={e => {
              query.value = e.currentTarget.value
            }}
            spellcheck={false}
            autoComplete='off'
          />
          <SearchHelp />
        </div>
        <div class='ml-auto flex shrink-0 items-center gap-1'>
          <Cleanup />
          <DropdownMenu
            label='更多操作'
            trigger={
              <Button
                size='icon'
                variant='outline'
                // Tinted while a view option is on, since the menu hides it.
                className={cn(viewOptions && 'border-brand bg-brand/10 text-brand')}
                title={viewOptions ? `更多（${viewOptions}）` : '更多'}
                aria-label='更多操作'
              >
                <IconDots size={14} aria-hidden='true' />
              </Button>
            }
          >
            <SettingCheckbox setting={giftTabHideRead}>隐藏已读</SettingCheckbox>
            <SettingCheckbox setting={giftTabSortReverse}>倒序</SettingCheckbox>
            <DropdownMenuGroup label='事件排序'>
              <DropdownMenuRadioItem
                checked={!sortByPrice}
                onSelect={() => {
                  giftTabSortByPrice.value = false
                }}
              >
                按时间排序
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                checked={sortByPrice}
                onSelect={() => {
                  giftTabSortByPrice.value = true
                }}
              >
                按价格排序
              </DropdownMenuRadioItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={unread.length === 0}
              onSelect={() =>
                markLiveEvents(
                  unread.flatMap(row => row.ids),
                  { read: true }
                )
              }
            >
              全部标为已读
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <GiftPriceFilter />
            <DropdownMenuSeparator />
            <SettingCheckbox setting={giftTabAutoMarkRead}>发送后自动标为已读</SettingCheckbox>
          </DropdownMenu>
        </div>
      </div>

      {visible && <KindFilter />}

      {!recording && <PausedNotice />}

      {storageError !== null && (
        <div class='text-[11px] text-danger'>无法写入浏览器数据库（{storageError}），记录只保留到刷新页面</div>
      )}

      <ScrollArea
        ref={viewportRef}
        // Bleeds to the dialog edge like the 烂梗库 list; fills the tab in 优化布局, else a fixed box once there are
        // records, so filtering doesn't resize the bottom-anchored dialog under the pointer.
        className={cn(
          '-mx-2.5 scroll-fade px-2.5',
          optimized ? 'min-h-0 flex-1' : hasRecords.value ? 'h-[min(480px,60vh)]' : 'max-h-[min(480px,60vh)]'
        )}
        // A double click would otherwise also select a word.
        onMouseDown={e => {
          if (e.detail > 1 && rowIdOf(e.target) !== null) e.preventDefault()
        }}
        onDblClick={e => {
          const id = rowIdOf(e.target)
          if (id !== null) toggleRead(id)
        }}
      >
        {!liveEventsLoaded.value ? (
          <ListMessage>加载中…</ListMessage>
        ) : list.length === 0 ? (
          <ListMessage>
            {!hasRecords.value && !recording
              ? '本直播间还没有记录'
              : !hasRecords.value
                ? '本直播间的醒目留言、礼物、大航海、红包和天选会记录在这里，双击可标为已读'
                : filtering
                  ? '没有符合条件的记录'
                  : '都已读'}
          </ListMessage>
        ) : (
          <ViewportList
            // A new filter or a re-read list makes cached row heights stale, which can blank the view; start fresh.
            key={key}
            items={list}
            viewportRef={viewportRef}
            overscan={4}
            paused={!visible}
          >
            {({ event, ids }) =>
              event.type === 'superchat' ? (
                <SuperChatRow key={event.id} sc={event} sending={sending.has(event.id)} />
              ) : (
                // By its oldest record, so a combo's row, and a tooltip open on it, outlast each new hit.
                <EventRow key={ids.at(-1)} event={event} />
              )
            }
          </ViewportList>
        )}
      </ScrollArea>

      {hasRecords.value && (
        <div class='text-[11px] text-ga6 tabular-nums'>
          {nf.format(list.length)} 条 · 未读 {nf.format(unread.length)} · ¥{nf.format(totalPrice)}
        </div>
      )}

      <RowPopovers />
    </div>
  )
}
