import { signal } from '@preact/signals'

/** Who placed a space page's 拉黑: us on them, or them on us. */
export type SpaceBlocker = 'me' | 'them'

/** Why B站 hides a space page's content. */
export type ClosedAccount = 'deleted' | 'banned'

/** Room display block cleared from the SSR `block_info` (live rooms). */
export const roomBlockUnlocked = signal(false)

/** Streamer's 拉黑 cleared from `getInfoByUser`'s `forbid_live` (live rooms). */
export const liveForbidUnlocked = signal(false)

/** 拉黑 cleared from `acc/relation` (space pages); `me` wins when both sides blocked. */
export const spaceBlockUnlocked = signal<SpaceBlocker | null>(null)

/** Content of a 注销 or 封禁 account restored from `acc/info` (space pages). */
export const spaceAccountRestored = signal<ClosedAccount | null>(null)
