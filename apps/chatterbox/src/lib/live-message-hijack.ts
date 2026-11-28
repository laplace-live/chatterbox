import { unsafeWindow } from '$'
import { installLiveMessageTap } from './live-messages'

if (location.hostname === 'live.bilibili.com') installLiveMessageTap(unsafeWindow.JSON)
