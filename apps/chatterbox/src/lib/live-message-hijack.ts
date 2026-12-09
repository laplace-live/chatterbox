import { unsafeWindow } from '$'
import { installLiveMessageTap } from './live-messages'
import { installSelfDanmakuBorder } from './self-danmaku-border'

if (location.hostname === 'live.bilibili.com') {
  installLiveMessageTap(unsafeWindow.JSON)
  installSelfDanmakuBorder()
}
