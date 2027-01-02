import { unsafeWindow } from '$'
import { installDanmakuUsername } from './danmaku-username'
import { installLiveMessageTap } from './live-messages'
import { installNeptuneBlockTrap } from './neptune-block'
import { installSelfDanmakuBorder } from './self-danmaku-border'
import { roomBlockUnlocked } from './unlock-status'

if (location.hostname === 'live.bilibili.com') {
  installLiveMessageTap(unsafeWindow.JSON)
  installSelfDanmakuBorder()
  installDanmakuUsername()
  // `block_info.block` ships only in live rooms' SSR `__NEPTUNE_IS_MY_WAIFU__`.
  console.log('[LAPLACE Chatterbox] neptune-hijack loaded')
  installNeptuneBlockTrap(unsafeWindow, () => {
    roomBlockUnlocked.value = true
  })
}
