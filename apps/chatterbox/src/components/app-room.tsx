import { useEffect, useRef } from 'preact/hooks'

import { startAiChatEngine, stopAiChatEngine } from '../lib/ai-chat'
import { startAudioOnly, stopAudioOnly } from '../lib/audio-only'
import { startAutoBlend, stopAutoBlend } from '../lib/auto-blend'
import { startAutoQuality, stopAutoQuality } from '../lib/auto-quality'
import { startAutoSeek, stopAutoSeek } from '../lib/auto-seek'
import { startCopyNinja, stopCopyNinja } from '../lib/copy-ninja/client'
import { copyNinjaEnabled, copyNinjaServerUrl, copyNinjaToken } from '../lib/copy-ninja/settings'
import { startDanmakuDirect, stopDanmakuDirect } from '../lib/danmaku-direct'
import { startLaplaceChatRelay, stopLaplaceChatRelay } from '../lib/laplace-chat/room-relay'
import { startLiveEvents, stopLiveEvents } from '../lib/live-events'
import { loop } from '../lib/loop'
import { PLAYER_WATERMARK_SELECTOR } from '../lib/player-dom'
import {
  aiChatEnabled,
  audioOnlyActive,
  autoBlendEnabled,
  danmakuDirectMode,
  dialogOpen,
  dialogWidth,
  floatingInputEnabled,
  hideUidWatermark,
  laplaceChatRelayEnabled,
  optimizeLayout,
} from '../lib/store'
import { startUserBlacklistHijack, stopUserBlacklistHijack } from '../lib/user-blacklist'
import { startVisionController, stopVisionController } from '../lib/vision/controller'
import { AudioOnlyControls } from './audio-only-controls'
import { AudioOnlyModeSelect } from './audio-only-mode-select'
import { Configurator, ConfiguratorButton, clampWidth } from './configurator'
import { FloatingInputBox, FloatingInputToggleButton } from './floating-input-box'
import { FoldableInfoItems } from './info-items'
import { StatusBar } from './status-bar'
import { AlertDialog } from './ui/alert-dialog'
import { UnlockChip } from './unlock-chip'

/** Runs `start` while `on` and `stop` otherwise, stopping on unmount too. */
function useModule(start: () => void, stop: () => void, on = true): void {
  useEffect(() => {
    if (on) start()
    else stop()
    return stop
  }, [on])
}

export function AppRoom() {
  useEffect(() => {
    void loop()
  }, [])

  useModule(startDanmakuDirect, stopDanmakuDirect, danmakuDirectMode.value)
  useModule(startAutoBlend, stopAutoBlend, autoBlendEnabled.value)
  useModule(startAiChatEngine, stopAiChatEngine, aiChatEnabled.value)

  // Reconnects when the URL or token is committed (inputs write on change, not per keystroke).
  useEffect(() => {
    if (!copyNinjaEnabled.value) return
    startCopyNinja()
    return () => stopCopyNinja()
  }, [copyNinjaEnabled.value, copyNinjaServerUrl.value, copyNinjaToken.value])

  useModule(startLaplaceChatRelay, stopLaplaceChatRelay, laplaceChatRelayEnabled.value)

  // Always on: it records while the panel is closed, and keeps stored events listed while recording is paused.
  useModule(startLiveEvents, stopLiveEvents)
  // Always on so users can pre-blacklist spammers via the chat-item menu even while 自动融入 is off.
  useModule(startUserBlacklistHijack, stopUserBlacklistHijack)
  // Signal-driven and idle while their setting is off, so they mount unconditionally and flip without a reload.
  useModule(startAudioOnly, stopAudioOnly)
  useModule(startAutoSeek, stopAutoSeek)
  useModule(startVisionController, stopVisionController)
  // One-shot: switches to 原画 once `livePlayer` shows up; toggling it applies on the next reload.
  useModule(startAutoQuality, stopAutoQuality)

  // B站 re-applies inline styles on `.app-body` post-hydration, so use a !important <style>
  // rule its inline writes can't clobber; rule text is rewritten reactively via `textContent`.
  const layoutStyleRef = useRef<HTMLStyleElement | null>(null)
  useEffect(() => {
    // Clear stale inline margin from older versions; match the exact old value ('1rem') so we don't wipe one B站 set.
    const stale = document.querySelector<HTMLElement>('.app-body')
    if (stale?.style.marginLeft === '1rem') stale.style.marginLeft = ''

    if (!optimizeLayout.value) return
    const style = document.createElement('style')
    layoutStyleRef.current = style
    document.head.appendChild(style)
    return () => {
      style.remove()
      layoutStyleRef.current = null
    }
  }, [optimizeLayout.value])

  // Cap `max-width`, not `margin-right`: B站 pins the width via JS keyed to `window.innerWidth`, so a margin frees no
  // space. +24 covers the dialog's `right-1` offset plus a gap; `clampWidth` keeps the reserve matching the dialog.
  useEffect(() => {
    const style = layoutStyleRef.current
    if (!style) return
    const rules = ['margin-left: 1rem !important']
    if (dialogOpen.value) {
      rules.push(`max-width: calc(100% - ${clampWidth(dialogWidth.value) + 24}px) !important`)
    }
    style.textContent = `.app-body { ${rules.join('; ')}; }`
  }, [optimizeLayout.value, dialogOpen.value, dialogWidth.value])

  useEffect(() => {
    if (!hideUidWatermark.value) return
    const style = document.createElement('style')
    style.textContent = `${PLAYER_WATERMARK_SELECTOR} { display: none !important; }`
    document.head.appendChild(style)
    return () => style.remove()
  }, [hideUidWatermark.value])

  return (
    <>
      {floatingInputEnabled.value && <FloatingInputBox />}
      <StatusBar>
        <UnlockChip />
        <FoldableInfoItems foldLabel={audioOnlyActive.value ? '主播信息与音量' : undefined}>
          <AudioOnlyControls />
        </FoldableInfoItems>
        <AudioOnlyModeSelect />
        {floatingInputEnabled.value && <FloatingInputToggleButton />}
        <ConfiguratorButton />
      </StatusBar>
      <Configurator />
      <AlertDialog />
    </>
  )
}
