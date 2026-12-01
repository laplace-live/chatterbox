import { useSignal } from '@preact/signals'
import { IconLockOpen } from '@tabler/icons-preact'
import { cn } from 'cn'

import {
  type ClosedAccount,
  liveForbidUnlocked,
  roomBlockUnlocked,
  type SpaceBlocker,
  spaceAccountRestored,
  spaceBlockUnlocked,
} from '../lib/unlock-status'
import { STATUS_BAR_BUTTON_CLASS, StatusBarCollapsible } from './status-bar'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

interface UnlockNotice {
  /** Restriction named in the chip label, e.g. `拉黑`. */
  kind: string
  detail: string
  link?: { href: string; label: string }
}

const ROOM_BLOCK_NOTICE: UnlockNotice = { kind: '屏蔽', detail: 'LAPLACE 直播助手已解除该直播间的展示限制' }

const LIVE_FORBID_NOTICE: UnlockNotice = { kind: '拉黑', detail: 'LAPLACE 直播助手已解除该直播间的部分拉黑限制' }

const SPACE_BLOCK_NOTICES: Record<SpaceBlocker, UnlockNotice> = {
  // Clearing our block also flips B站's header button to 关注 and ⋮ to 加入黑名单, so link the only way left to unblock.
  me: {
    kind: '拉黑',
    detail: 'LAPLACE 直播助手已解除你对该用户的拉黑限制，如需取消拉黑请前往',
    link: { href: 'https://account.bilibili.com/account/blacklist', label: '黑名单管理' },
  },
  them: { kind: '拉黑', detail: 'LAPLACE 直播助手已解除该用户的部分拉黑限制' },
}

const CLOSED_ACCOUNT_NOTICES: Record<ClosedAccount, UnlockNotice> = {
  deleted: { kind: '注销', detail: 'LAPLACE 直播助手已恢复该注销账号的可见内容' },
  banned: { kind: '封禁', detail: 'LAPLACE 直播助手已恢复该封禁账号的可见内容' },
}

function activeNotices(): UnlockNotice[] {
  const notices: UnlockNotice[] = []
  if (roomBlockUnlocked.value) notices.push(ROOM_BLOCK_NOTICE)
  if (liveForbidUnlocked.value) notices.push(LIVE_FORBID_NOTICE)
  const blocker = spaceBlockUnlocked.value
  if (blocker) notices.push(SPACE_BLOCK_NOTICES[blocker])
  const account = spaceAccountRestored.value
  if (account) notices.push(CLOSED_ACCOUNT_NOTICES[account])
  return notices
}

/** Status bar chip naming the B站 restrictions lifted on this page; renders nothing while none are. */
export function UnlockChip() {
  const notices = activeNotices()
  return notices.length > 0 ? <UnlockChipButton notices={notices} /> : null
}

function UnlockChipButton({ notices }: { notices: UnlockNotice[] }) {
  const open = useSignal(false)
  const kinds = [...new Set(notices.map(n => n.kind))].join('、')
  const name = notices.map(n => n.detail + (n.link?.label ?? '')).join('\n')

  return (
    <Popover open={open.value} onOpenChange={v => (open.value = v)}>
      <PopoverTrigger>
        <button
          type='button'
          id='laplace-unlock-chip'
          title={name}
          aria-label={name}
          aria-haspopup='dialog'
          aria-expanded={open.value}
          class={cn(STATUS_BAR_BUTTON_CLASS, 'bg-brand')}
        >
          <IconLockOpen size={16} stroke={2} aria-hidden='true' />
          <StatusBarCollapsible>
            <span class='ml-1'>{kinds}已解锁</span>
          </StatusBarCollapsible>
        </button>
      </PopoverTrigger>
      <PopoverContent side='top' align='end' className='w-max max-w-[min(360px,calc(100vw-24px))] p-3 text-[13px]'>
        {/* keep-all wraps CJK at the comma, not mid-phrase; break-words still splits a phrase wider than the popover. */}
        <ul class='m-0 flex list-none flex-col gap-2 p-0 break-words break-keep'>
          {notices.map(n => (
            <li key={n.detail}>
              {n.detail}
              {n.link && (
                <a href={n.link.href} target='_blank' rel='noopener' class='text-link no-underline'>
                  {n.link.label} ↗
                </a>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
