import { enforceHttps, isAnonUid } from '@laplace.live/chat-sdk'
import { useSignal } from '@preact/signals'
import {
  IconBoltFilled,
  IconCheck,
  IconFilter,
  IconGenderFemale,
  IconGenderMale,
  IconNotes,
} from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'

import { fetchUserCard, type UserCard } from '../lib/api'
import { getUserNote } from '../lib/user-notes'
import { Button } from './ui/button'
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu'
import { Popover } from './ui/popover'
import { Tooltip } from './ui/tooltip'
import { UserNoteEditor } from './user-note-editor'

/** Who a {@link UserMenu} is about. */
export interface MenuUser {
  /** Negative for a viewer an anonymous room masks. */
  uid: number
  name: string
  /** The profile card's stands in for a missing one. */
  avatar?: string
}

export interface UserMenuProps {
  /** Whose menu is open, and the button it hangs from; null while closed. */
  target: { user: MenuUser; anchor: HTMLElement } | null
  /** Shown under the header, such as when the user's event was sent. */
  time?: ComponentChildren
  onFilter: (uid: number) => void
  onClose: () => void
}

/** LAPLACE Chat's user dropdown; goes inside any {@link Popover} holding its anchor, so clicks in it keep that open. */
export function UserMenu({ target, time, onFilter, onClose }: UserMenuProps) {
  const user = target?.user
  return (
    <Popover className='absolute' open={target !== null} onOpenChange={onClose} anchor={target?.anchor}>
      {user && (
        <DropdownMenuContent
          key={user.uid}
          label={`用户菜单：${user.name}`}
          className='w-88'
          onClose={() => {
            onClose()
            target.anchor.focus()
          }}
        >
          <Header user={user} />
          {time && <div class='px-2 pt-1.5 pb-1 leading-none'>{time}</div>}
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<IconFilter size={14} aria-hidden='true' />} onSelect={() => onFilter(user.uid)}>
            筛选该用户
          </DropdownMenuItem>
          {!isAnonUid(user.uid) && (
            <DropdownMenuGroup label='外部功能'>
              <DropdownMenuLinkItem href={`https://space.bilibili.com/${user.uid}`}>哔哩哔哩空间…</DropdownMenuLinkItem>
              <DropdownMenuLinkItem href={`https://laplace.live/user/${user.uid}`}>更多用户信息…</DropdownMenuLinkItem>
            </DropdownMenuGroup>
          )}
        </DropdownMenuContent>
      )}
    </Popover>
  )
}

/** `uid`'s profile card; null until it loads, if that fails, and for masked viewers, who have none. */
function useUserCard(uid: number): UserCard | null {
  const [card, setCard] = useState<UserCard | null>(null)
  useEffect(() => {
    if (isAnonUid(uid)) return
    let stale = false
    fetchUserCard(uid).then(
      loaded => {
        if (!stale) setCard(loaded)
      },
      // The menu works without it.
      () => {}
    )
    return () => {
      stale = true
    }
  }, [uid])
  return card
}

const focusField = (el: HTMLElement | null) => el?.querySelector('textarea')?.focus()

function Header({ user: { uid, name, avatar } }: { user: MenuUser }) {
  const card = useUserCard(uid)
  const profile = card?.card
  const verify = profile?.official_verify
  const editingNote = useSignal(false)
  const face = enforceHttps(avatar || profile?.face)
  const shownName = name || profile?.name

  return (
    // Pulled over the menu's padding so the backdrop reaches its edges.
    <div class='relative isolate -mx-1 -mt-1 flex flex-col gap-1.5 overflow-hidden px-3 pt-2.5'>
      {face && (
        <img
          src={`${face}@160w_160h.webp`}
          alt=''
          class='absolute inset-x-0 top-0 -z-10 h-[120px] max-h-full w-full scale-125 mask-linear-[to_bottom,rgb(0_0_0/0.4),transparent_85%] object-cover blur-sm'
        />
      )}
      <div class='flex items-start gap-2'>
        <Avatar face={face} />
        <div class='flex min-w-0 flex-1 flex-col gap-0.5'>
          <div class='flex items-center gap-1'>
            {shownName ? (
              <CopyButton text={shownName} className='font-semibold'>
                {shownName}
              </CopyButton>
            ) : (
              <span class='font-semibold'>未知用户名</span>
            )}
            {profile && <Gender sex={profile.sex} />}
            {!isAnonUid(uid) && (
              <NoteButton
                note={getUserNote(uid)?.note}
                editing={editingNote.value}
                onClick={() => {
                  editingNote.value = !editingNote.value
                }}
              />
            )}
          </div>
          {isAnonUid(uid) ? (
            <div class='text-[11px] text-ga6'>匿名用户</div>
          ) : (
            <>
              <CopyButton text={`UID:${uid}`} className='font-mono text-[11px] text-ga6'>
                UID:{uid}
              </CopyButton>
              <div class='flex flex-wrap gap-x-2 text-[11px] text-ga6'>
                <Count label='关注' value={profile?.attention} />
                <Count label='粉丝' value={card?.follower} />
              </div>
            </>
          )}
          {verify && verify.type >= 0 && (
            <div class='flex items-start gap-1 text-[11px]'>
              <Badge className={verify.type === 0 ? 'bg-yellow-500' : 'bg-blue-500'}>
                <IconBoltFilled size={9} aria-hidden='true' />
              </Badge>
              {verify.desc}
            </div>
          )}
        </div>
      </div>
      {profile?.sign && (
        <div class='text-[11px] wrap-break-word whitespace-pre-wrap text-ga6 select-text'>{profile.sign}</div>
      )}
      {editingNote.value && (
        <div ref={focusField} class='text-[11px]'>
          <UserNoteEditor uid={uid} />
        </div>
      )}
    </div>
  )
}

/** The avatar at 48px on a live page, linking to its full size. */
function Avatar({ face }: { face: string }) {
  const className = 'block size-16 shrink-0 overflow-hidden rounded-full bg-ga2'
  if (!face) return <span class={className} />
  return (
    <a href={face} target='_blank' rel='noopener' title='查看头像' class={className}>
      <img src={`${face}@160w_160h.webp`} alt='头像' class='size-full object-cover' />
    </a>
  )
}

/** A small round mark beside a line of text. */
function Badge({ title, className, children }: { title?: string; className: string; children: ComponentChildren }) {
  return (
    <span
      title={title}
      class={cn('inline-flex size-[14px] shrink-0 items-center justify-center rounded-full text-white', className)}
    >
      {children}
    </span>
  )
}

/** B站 sends 保密 for an undisclosed gender, which shows nothing. */
function Gender({ sex }: { sex: string }) {
  if (sex !== '男' && sex !== '女') return null
  const Icon = sex === '男' ? IconGenderMale : IconGenderFemale
  return (
    <Badge title={sex} className={sex === '男' ? 'bg-blue-500' : 'bg-pink-500'}>
      <Icon size={10} aria-hidden='true' />
    </Badge>
  )
}

/** A follow count; a dash holds its place until the card loads. */
function Count({ label, value }: { label: string; value: number | undefined }) {
  return (
    <span>
      <span class='tabular-nums'>{value?.toLocaleString('zh-CN') ?? '—'}</span> {label}
    </span>
  )
}

function NoteButton({ note, editing, onClick }: { note: string | undefined; editing: boolean; onClick: () => void }) {
  const label = note ? '编辑备注' : '添加备注'
  return (
    <Tooltip content={<div class='line-clamp-6 max-w-80 wrap-break-word whitespace-pre-wrap'>{note ?? label}</div>}>
      <Button
        size='icon'
        variant='ghost'
        aria-label={label}
        aria-expanded={editing}
        className={cn('size-5 shrink-0 shadow-none', note ? 'text-brand' : 'text-ga5')}
        onClick={onClick}
      >
        <IconNotes size={14} aria-hidden='true' />
      </Button>
    </Tooltip>
  )
}

/** Text that copies `text` when clicked, with a check mark once it has. */
function CopyButton({ text, className, children }: { text: string; className?: string; children: ComponentChildren }) {
  const copied = useSignal(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      alert(`复制失败，请手动复制：${text}`)
      return
    }
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 1500)
  }
  return (
    <button
      type='button'
      title='点击复制'
      class={cn(
        'inline-flex min-w-0 cursor-pointer items-center gap-1 self-start border-none bg-transparent p-0 text-left text-inherit hover:text-brand',
        className
      )}
      onClick={() => void copy()}
    >
      <span class='min-w-0 wrap-anywhere'>{children}</span>
      {copied.value && <IconCheck size={12} aria-label='已复制' class='shrink-0 text-brand' />}
    </button>
  )
}
