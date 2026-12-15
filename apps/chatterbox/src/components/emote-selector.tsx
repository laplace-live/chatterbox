import { useSignal } from '@preact/signals'
import { IconMoodSmile, IconStar, IconStarFilled } from '@tabler/icons-preact'
import { cn } from 'cn'
import type { ComponentChildren } from 'preact'

import type { BilibiliEmoticon, FavoriteEmote } from '../types'

import { isFavorite, resolveFavorite, toggleFavorite } from '../lib/emote-favorites'
import { formatEmoteReject } from '../lib/emoticon'
import { appendLog } from '../lib/log'
import { runManualSend } from '../lib/normal-send'
import { enqueueDanmaku, SendPriority } from '../lib/send-queue'
import { cachedEmoticonPackages, favoriteEmotes } from '../lib/store'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { ScrollArea } from './ui/scroll-area'

// String sentinel can't collide with the numeric `pkg_id`s real packages use.
const FAVORITES_TAB = 'favorites'

/**
 * Emote picker: image click sends (B站 needs the exact `emoticon_unique`, so no textarea compose), name copies, star favorites.
 * `contentClassName` replaces the default width, which tracks the Configurator dialog's.
 */
export function EmoteSelector({ contentClassName }: { contentClassName?: string }) {
  const open = useSignal(false)
  const copiedId = useSignal<string | null>(null)
  // The id, not the index, so a cache refresh that reorders/drops packages (room switch) can't strand the selection.
  const activePkgId = useSignal<number | typeof FAVORITES_TAB | null>(null)
  const packages = cachedEmoticonPackages.value
  const favorites = favoriteEmotes.value
  const hasFavorites = favorites.length > 0

  // Explicit pick wins, else 收藏 when there are favorites, else pkg 0. A pick that no longer resolves (mid
  // room-switch) falls back to pkg 0, or to 收藏 while no packages are loaded.
  const pick = activePkgId.value ?? (hasFavorites ? FAVORITES_TAB : null)
  const activePkg = pick === FAVORITES_TAB ? undefined : (packages.find(pkg => pkg.pkg_id === pick) ?? packages[0])
  const isLoading = !hasFavorites && packages.length === 0

  const handleSend = async (unique: string) => {
    open.value = false

    // Other-room favorites stay clickable; gate the send so B站 doesn't echo the raw id back as plain text.
    const rejected = formatEmoteReject(unique, '手动表情')
    if (rejected) {
      appendLog(rejected)
      return
    }

    await runManualSend(async (roomId, csrfToken) => {
      const result = await enqueueDanmaku(unique, roomId, csrfToken, SendPriority.MANUAL, 'emote')
      appendLog(result, '手动表情', unique)
    })
  }

  const handleCopy = async (unique: string) => {
    try {
      await navigator.clipboard.writeText(unique)
    } catch {
      // Clipboard rejects in insecure contexts / on denied permission; alert so the user still gets the id.
      alert(`复制失败，请手动复制：${unique}`)
      return
    }
    copiedId.value = unique
    setTimeout(() => {
      // peek() so a stale timeout doesn't clobber a newer copy on another emote.
      if (copiedId.peek() === unique) copiedId.value = null
    }, 1500)
  }

  const handleToggleFav = (emo: FavoriteEmote) => {
    // Reassign (never mutate) so the gmSignal effect fires and persists.
    favoriteEmotes.value = toggleFavorite(favoriteEmotes.value, emo)
  }

  return (
    <Popover open={open.value} onOpenChange={v => (open.value = v)}>
      <PopoverTrigger>
        {/* Variant flip lights the button up while the picker is open. */}
        <Button variant={open.value ? 'default' : 'outline'} size='sm' title='表情' className='flex items-center'>
          <IconMoodSmile size={14} aria-hidden='true' />
          表情
        </Button>
      </PopoverTrigger>
      <PopoverContent
        // Open UP so the picker doesn't push the AI Evasion checkbox past the dialog's clipped bottom edge.
        side='top'
        // Default fits the dialog width; a narrower resized dialog clips it via overflow-hidden (same caveat as Combobox).
        className={cn(
          'flex flex-col',
          contentClassName ?? 'w-[calc(var(--laplace-chatterbox-dialog-width,320px)-20px)]'
        )}
      >
        {isLoading ? (
          <div class='p-2 text-ga6'>表情数据加载中…</div>
        ) : (
          <>
            {/* `border-solid` explicit: preflight is off, so a width-only `border-b` renders nothing. */}
            <ScrollArea role='tablist' className='flex shrink-0 gap-1 border-b border-solid border-ga2 px-2'>
              <EmoteTab
                key={FAVORITES_TAB}
                active={!activePkg}
                label='收藏'
                title={`收藏 (${favorites.length})`}
                onPick={() => {
                  activePkgId.value = FAVORITES_TAB
                }}
              >
                <span class='flex size-12 items-center justify-center'>
                  {hasFavorites ? (
                    <IconStarFilled size={26} class='text-brand' />
                  ) : (
                    <IconStar size={26} class='text-ga6' />
                  )}
                </span>
              </EmoteTab>
              {packages.map(pkg => {
                const cover = pkg.emoticons[0]
                return (
                  <EmoteTab
                    key={pkg.pkg_id}
                    active={pkg.pkg_id === activePkg?.pkg_id}
                    label={pkg.pkg_name}
                    title={`${pkg.pkg_name} (${pkg.emoticons.length})`}
                    onPick={() => {
                      activePkgId.value = pkg.pkg_id
                    }}
                  >
                    {cover?.url ? (
                      <img src={cover.url} alt='' class='size-12 object-contain' loading='lazy' />
                    ) : (
                      <span class='px-1 text-[11px] leading-none text-ga6'>{pkg.pkg_name}</span>
                    )}
                  </EmoteTab>
                )
              })}
            </ScrollArea>
            {/* Fixed height keeps the popover top stationary across tabs; keyed so switching resets scroll. */}
            <ScrollArea key={activePkg?.pkg_id ?? FAVORITES_TAB} className='h-[min(240px,38vh)] p-2'>
              {activePkg ? (
                <EmoteGrid title={activePkg.pkg_name} count={activePkg.emoticons.length}>
                  {activePkg.emoticons.map(emo => (
                    <EmoteCell
                      key={emo.emoticon_id}
                      emo={emo}
                      copied={copiedId.value === emo.emoticon_unique}
                      isFav={isFavorite(favorites, emo.emoticon_unique)}
                      onSend={handleSend}
                      onCopy={handleCopy}
                      onToggleFav={() => handleToggleFav(emo)}
                    />
                  ))}
                </EmoteGrid>
              ) : favorites.length === 0 ? (
                <div class='p-3 text-center text-[11px] leading-relaxed text-ga6'>
                  还没有收藏的表情
                  <br />
                  把鼠标移到表情上，点左上角的 ☆ 即可收藏
                </div>
              ) : (
                <EmoteGrid title='收藏' count={favorites.length}>
                  {favorites.map(fav => {
                    // Live cache gives fresh perm/lock state; a missing one (other room / loading) falls back to its snapshot.
                    const { live, unavailable } = resolveFavorite(fav.emoticon_unique, packages)
                    return (
                      <EmoteCell
                        key={fav.emoticon_unique}
                        emo={live ?? favoriteToEmoticon(fav)}
                        copied={copiedId.value === fav.emoticon_unique}
                        isFav
                        unavailable={unavailable}
                        onSend={handleSend}
                        onCopy={handleCopy}
                        onToggleFav={() => handleToggleFav(live ?? fav)}
                      />
                    )
                  })}
                </EmoteGrid>
              )}
            </ScrollArea>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

interface EmoteTabProps {
  active: boolean
  label: string
  title: string
  onPick: () => void
  children: ComponentChildren
}

function EmoteTab({ active, label, title, onPick, children }: EmoteTabProps) {
  return (
    <button
      type='button'
      role='tab'
      aria-selected={active}
      aria-label={label}
      title={title}
      onClick={onPick}
      class={cn(
        'relative flex shrink-0 items-center justify-center',
        'm-0 bg-transparent p-0.5',
        // `border-b-2` transparent on inactive tabs so the row height doesn't shift as selection moves.
        'cursor-pointer border-0 border-b-2 border-solid border-transparent transition',
        '[&:not(:disabled):hover]:brightness-95',
        active ? 'border-brand bg-ga1s opacity-100' : 'opacity-55'
      )}
    >
      {children}
    </button>
  )
}

/** Section heading with its emote count, over the wrapping emote grid. */
function EmoteGrid({ title, count, children }: { title: string; count: number; children: ComponentChildren }) {
  return (
    <>
      <div class='mb-1 text-[11px] font-bold text-ga6'>
        {title}
        <span class='ml-2 font-normal'>({count})</span>
      </div>
      <div class='flex flex-wrap gap-1'>{children}</div>
    </>
  )
}

/** Cell-ready emote from a favorite snapshot; `perm` stays undefined (unlocked), grayed state comes from `unavailable`. */
function favoriteToEmoticon(fav: FavoriteEmote): BilibiliEmoticon {
  return {
    emoji: fav.emoji,
    descript: fav.descript ?? fav.emoji,
    url: fav.url,
    emoticon_unique: fav.emoticon_unique,
    emoticon_id: 0,
  }
}

interface EmoteCellProps {
  emo: BilibiliEmoticon
  /** Whether this emote is the one currently flashing the “已复制” hint. */
  copied: boolean
  /** Whether this emote is currently favorited (controls the star glyph). */
  isFav: boolean
  /** Other-room favorite: not in the current room, so dimmed with an 其他房间 banner and rejected in `handleSend`. Defaults to false. */
  unavailable?: boolean
  /** Send the emote (image click). Closing the popover is the caller's job. */
  onSend: (unique: string) => void
  /** Copy the emote's `emoticon_unique` to the clipboard (name click). */
  onCopy: (unique: string) => void
  /** Toggle this emote's membership in 收藏 (star click). */
  onToggleFav: () => void
}

/** A single grid emote: favorite-toggle star over an image button (sends) over a name button (copies the id). */
function EmoteCell({ emo, copied, isFav, unavailable = false, onSend, onCopy, onToggleFav }: EmoteCellProps) {
  // `perm === 0`: server-locked for this user (level / 粉丝团 / 舰长 / etc.).
  const isLocked = emo.perm === 0
  const lockText = emo.unlock_show_text?.trim() || ''
  const dimmed = isLocked || unavailable
  const sendTitleParts: string[] = [emo.emoji, `点击发送: ${emo.emoticon_unique}`]
  if (unavailable) {
    sendTitleParts.push('⊘ 该表情不在当前房间，无法发送')
  } else if (isLocked) {
    sendTitleParts.push(lockText ? `🔒 该表情需要 ${lockText} 才能发送` : '🔒 该表情已被平台锁定')
  }

  return (
    // Star is a sibling of the image button, not nested: a <button> inside the shared <Button> would be invalid markup.
    <div class='group relative flex w-15 flex-col items-center gap-0.5'>
      {/* Top-left, clear of the top-right lock badge. */}
      <button
        type='button'
        aria-label={isFav ? '取消收藏' : '收藏'}
        aria-pressed={isFav}
        title={isFav ? '取消收藏' : '收藏'}
        onClick={onToggleFav}
        class={cn(
          'absolute top-0 left-0 z-10 m-0 flex items-center justify-center',
          'cursor-pointer rounded-br border-none p-px leading-none',
          'bg-black/20 transition hover:bg-black/45',
          isFav ? 'opacity-100' : 'opacity-30 group-hover:opacity-100'
        )}
      >
        {isFav ? <IconStarFilled size={13} class='text-[#FFC400]' /> : <IconStar size={13} class='text-white' />}
      </button>
      <Button
        type='button'
        variant='outline'
        title={sendTitleParts.join('\n')}
        // Locked / other-room emotes stay clickable so `handleSend` can emit a uniform 🔒 / 🚫 log.
        onClick={() => onSend(emo.emoticon_unique)}
        className={cn('relative p-0.5', dimmed && 'opacity-60')}
      >
        <img src={emo.url} alt={emo.emoji} class='size-15 object-contain' loading='lazy' />
        {unavailable ? (
          <span
            // Bottom strip, not a corner badge: 其他房间 would collide with the always-on top-left star.
            class={cn(
              'absolute inset-x-0 bottom-0',
              'text-center text-[9px] leading-tight text-white',
              'pointer-events-none'
            )}
            style={{ background: 'rgba(0, 0, 0, 0.6)' }}
          >
            其他房间
          </span>
        ) : (
          isLocked && (
            <span
              class={cn(
                'absolute top-px right-px p-0.5',
                'rounded-sm text-[9px] leading-none text-white',
                'pointer-events-none whitespace-nowrap'
              )}
              // API supplies this colour per emote, so it can't be a static class.
              style={{ background: emo.unlock_show_color || 'rgba(0, 0, 0, 0.6)' }}
            >
              {lockText || '🔒'}
            </span>
          )
        )}
      </Button>
      {/* Raw <button>, not <Button>: the shared Button's `min-h-6` and padding would dwarf the name label. */}
      <button
        type='button'
        title={`点击复制: ${emo.emoticon_unique}`}
        onClick={() => onCopy(emo.emoticon_unique)}
        class={cn(
          'm-0 border-none bg-transparent p-0',
          'w-full truncate',
          'text-[10px] leading-tight text-inherit',
          'cursor-pointer transition',
          'hover:text-brand',
          copied && 'font-bold text-brand'
        )}
      >
        {copied ? '已复制' : emo.emoji}
      </button>
    </div>
  )
}
