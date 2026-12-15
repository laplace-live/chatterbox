/** Pure helpers (lookup / classification / log formatting) over the cached Bilibili emoticon list. */

import type { BilibiliEmoticon, BilibiliEmoticonPackage } from '../types'

import { cachedEmoticonPackages } from './store'

/** `true` when `msg` exactly matches the `emoticon_unique` of any cached emoticon. */
export function isEmoticonUnique(msg: string): boolean {
  return findEmoticon(msg) !== null
}

/** Cached emoticon entry whose `emoticon_unique` matches `msg`, else `null`. */
export function findEmoticon(msg: string, packages = cachedEmoticonPackages.value): BilibiliEmoticon | null {
  for (const pkg of packages) {
    for (const e of pkg.emoticons) {
      if (e.emoticon_unique === msg) return e
    }
  }
  return null
}

/**
 * Why this account can't send `unique` as an emote in this room, or `null` when it can. An emote the account
 * can't use (another room's, a locked one, a 充电 `upower_` one) would go out as its raw ID in plain text.
 */
export function emoticonSendBlock(
  unique: string,
  packages: BilibiliEmoticonPackage[] = cachedEmoticonPackages.value
): 'loading' | 'unavailable' | 'locked' | null {
  if (packages.length === 0) return 'loading'
  const emo = findEmoticon(unique, packages)
  if (!emo) return 'unavailable'
  return emo.perm === 0 ? 'locked' : null
}

/** Log line for {@link emoticonSendBlock}, or `null` when `unique` is sendable. */
export function formatEmoticonSendBlock(unique: string, label: string): string | null {
  const block = emoticonSendBlock(unique)
  if (block === 'loading') return `⏳ ${label}：表情列表尚未加载，已阻止发送 ${unique}`
  if (block === 'unavailable') return formatUnavailableEmoticonReject(unique, label)
  if (block === 'locked') return formatLockedEmoticonReject(unique, label)
  return null
}

/** `true` when `msg` is a known emoticon the user can't send (`perm === 0`); unknown/unlocked → `false`. */
export function isLockedEmoticon(msg: string): boolean {
  return findEmoticon(msg)?.perm === 0
}

/**
 * Log line for a locked-emoticon rejection. Assumes `msg` is already known locked
 * (gate on `isLockedEmoticon`); reason falls back to `权限不足` without `unlock_show_text`.
 */
function formatLockedEmoticonReject(msg: string, label: string): string {
  const reqText = findEmoticon(msg)?.unlock_show_text?.trim()
  const reason = reqText ? `需要 ${reqText}` : '权限不足'
  return `🔒 ${label}：${msg} 已被平台锁定（${reason}），已阻止发送`
}

// Heuristic for B站 emoticon_unique IDs: `room_<room>_<id>`, `official_<id>`, and 充电 emotes named
// `upower_[<name>]`. Conservative: false-match cost is a log instead of a send, and ID-shaped chat text is rare.
const EMOTICON_UNIQUE_PATTERN = /^(?:[a-z]+(?:_\d+)+|upower_\[[^\]]+\])$/

/** `true` when `msg` is shaped like an `emoticon_unique` ID, whether or not the cache has loaded. */
export function looksLikeEmoticonUnique(msg: string): boolean {
  return EMOTICON_UNIQUE_PATTERN.test(msg)
}

/**
 * `true` when `msg` is ID-shaped but not in the room's cache — B站 echoes such a raw ID
 * as plain text instead of the emote. Empty cache → `false` (can't tell unavailable from still-loading).
 */
export function isUnavailableEmoticon(msg: string): boolean {
  return looksLikeEmoticonUnique(msg) && cachedEmoticonPackages.value.length > 0 && !isEmoticonUnique(msg)
}

/** Log line for an unavailable-emoticon rejection. */
function formatUnavailableEmoticonReject(msg: string, label: string): string {
  return `🚫 ${label}：${msg} 不在当前房间表情包内，已阻止发送`
}

/** `true` for an emote ID, sendable or not: such text goes out whole, never replaced, split or given a random char. */
export function isEmoteId(msg: string): boolean {
  return isEmoticonUnique(msg) || isUnavailableEmoticon(msg)
}

/** Log line rejecting a locked or unavailable emote, or `null` when `msg` is neither. */
export function formatEmoteReject(msg: string, label: string): string | null {
  if (isLockedEmoticon(msg)) return formatLockedEmoticonReject(msg, label)
  if (isUnavailableEmoticon(msg)) return formatUnavailableEmoticonReject(msg, label)
  return null
}
