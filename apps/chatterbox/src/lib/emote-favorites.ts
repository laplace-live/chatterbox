/** Pure core for emote favorites; the persisted list lives in `./store`. */

import type { BilibiliEmoticon, BilibiliEmoticonPackage, FavoriteEmote } from '../types'

/** `true` when `unique` is already in the favorites `list`. */
export function isFavorite(list: FavoriteEmote[], unique: string): boolean {
  return list.some(f => f.emoticon_unique === unique)
}

/**
 * Toggle `emo`'s membership in `list` as a new array, so the signal fires. Appends a snapshot without the volatile
 * `perm`/`unlock_show_text`/…, so a favorited locked emote unlocks once re-read from the live cache.
 */
export function toggleFavorite(list: FavoriteEmote[], emo: FavoriteEmote): FavoriteEmote[] {
  if (isFavorite(list, emo.emoticon_unique)) return list.filter(f => f.emoticon_unique !== emo.emoticon_unique)
  const { emoticon_unique, url, emoji, descript } = emo
  return [...list, { emoticon_unique, url, emoji, descript }]
}

/**
 * Resolve a favorite against the room's packages: the live emote (fresh `perm`/lock state) when found, and whether
 * it's `unavailable` there. An empty cache counts as available, so favorites aren't briefly grayed at startup.
 */
export function resolveFavorite(
  unique: string,
  packages: BilibiliEmoticonPackage[]
): { live: BilibiliEmoticon | null; unavailable: boolean } {
  for (const pkg of packages) {
    for (const e of pkg.emoticons) {
      if (e.emoticon_unique === unique) return { live: e, unavailable: false }
    }
  }
  return { live: null, unavailable: packages.length > 0 }
}
