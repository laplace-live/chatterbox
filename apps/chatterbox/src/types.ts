/** `GetDMConfigByGroup` response, reduced to the color fields the script reads. */
export interface DanmakuConfigResponse {
  data: {
    group: Array<{ color: Array<{ color_hex: string; status: number }> }>
  }
}

/** WBI signing keys extracted from Bilibili nav API. */
export interface BilibiliWbiKeys {
  img_key: string
  sub_key: string
}

export interface BilibiliEmoticon {
  emoji: string
  descript: string
  url: string
  emoticon_unique: string
  emoticon_id: number
  /** Usage permission: `1` sendable, `0` locked. Only on live `GetEmoticons` response. */
  perm?: number
  /** Human-readable unlock requirement (e.g. `粉丝团`, `lv.5`, `舰长`); empty when unlocked for all. */
  unlock_show_text?: string
  /** Hex color string Bilibili uses for the unlock badge (e.g. `#FF6699`). */
  unlock_show_color?: string
}

export interface BilibiliEmoticonPackage {
  pkg_id: number
  pkg_name: string
  pkg_type: number
  pkg_descript: string
  emoticons: BilibiliEmoticon[]
}

export interface BilibiliGetEmoticonsResponse {
  code: number
  data: {
    data: BilibiliEmoticonPackage[]
  }
}

/** User-pinned emote, persisted across sessions/rooms. Self-contained snapshot so it renders even when its source package isn't loaded. */
export interface FavoriteEmote {
  emoticon_unique: string
  url: string
  emoji: string
  descript?: string
}

/** Normalized Bilibili live fans medal entry across `fansMedal/panel` and `getInfoByUser`. */
export interface FansMedal {
  medalId: number
  medalName: string
  level: number
  targetId: number
  targetName: string
  roomId: number
  colorStart: string
  colorEnd: string
  colorBorder: string
  colorText: string
  /** Guard (大航海) icon URL from the medal payload, empty unless the medal is lit and guarded. */
  guardIcon: string
  isLighted: boolean
  guardLevel: number
  todayFeed: number
  dayLimit: number
}
