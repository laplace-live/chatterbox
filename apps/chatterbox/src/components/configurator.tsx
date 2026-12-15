import { cn } from 'cn'
import type { ComponentChildren, TargetedPointerEvent } from 'preact'

import { startPointerDrag } from '../lib/pointer-drag'
import { activeTab, dialogOpen, dialogWidth, optimizeLayout, sendMsg } from '../lib/store'
import { AboutTab } from './about-tab'
import { AiChatSection } from './ai-chat-section'
import { AutoBlendControls } from './auto-blend-controls'
import { AutoSendControls } from './auto-send-controls'
import { CopyNinjaTab } from './copy-ninja-tab'
import { GiftTab } from './gift-tab'
import { LogPanel } from './log-panel'
import { MemesList } from './memes-list'
import { NormalSendTab } from './normal-send-tab'
import { SettingsTab } from './settings-tab'
import { STATUS_BAR_BUTTON_CLASS } from './status-bar'
import { SttTab } from './stt-tab'
import { Tabs } from './tabs'
import { ScrollArea } from './ui/scroll-area'

// MIN keeps action rows on one line; MAX caps drag on widescreen; margin clamps smaller windows tighter.
const DIALOG_MIN_WIDTH = 180
const DIALOG_MAX_WIDTH = 900
const DIALOG_VIEWPORT_MARGIN = 40

/** Clamp a dialog width to the viewport-aware envelope; re-reads `window.innerWidth`, so a mid-drag resize applies. */
export function clampWidth(raw: number): number {
  const viewportMax = Math.min(DIALOG_MAX_WIDTH, window.innerWidth - DIALOG_VIEWPORT_MARGIN)
  return Math.max(DIALOG_MIN_WIDTH, Math.min(raw, viewportMax))
}

export function Configurator() {
  const tab = activeTab.value
  const visible = dialogOpen.value
  const optimized = optimizeLayout.value
  // Clamp at read time so a stored width from a wider session doesn't overflow a narrower viewport.
  const width = clampWidth(dialogWidth.value)

  // Optimized: panel owns the scroll (dialog is overflow-hidden). Legacy: dialog scrolls, panel grows.
  const panel = (id: string, content: ComponentChildren) => (
    <ScrollArea
      className={cn(
        // Horizontal padding lives on the per-tab wrapper, not the dialog (which also holds `<Tabs />`).
        'px-[10px]',
        tab !== id && 'hidden',
        tab === id && optimized && 'min-h-0 flex-1',
        // Visible overflow keeps the dialog as the sticky accordion headers' scroll container.
        tab === id && !optimized && 'block overflow-visible'
      )}
    >
      {content}
    </ScrollArea>
  )

  return (
    <ScrollArea
      id='laplace-chatterbox-dialog'
      // One z-index below the status bar, so its popovers (trapped in the bar's stacking context) render over this dialog.
      className={cn(
        'fixed right-1 bottom-[calc(34px)] z-2147483646 text-[13px]',
        'min-w-12.5 rounded bg-bg1 shadow-md ring ring-ga6/30',
        !visible && 'hidden',
        visible && optimized && 'flex h-[calc(100vh-110px)] flex-col overflow-hidden',
        visible && !optimized && 'block max-h-[calc(100vh-110px)]'
      )}
      style={{ width: `${width}px`, '--laplace-chatterbox-dialog-width': `${width}px` }}
    >
      <ResizeHandle />
      <Tabs />

      {panel(
        'fasong',
        <>
          <AutoSendControls />
          <div class='my-1'>
            <AutoBlendControls />
          </div>
          <div class='my-1'>
            <AiChatSection />
          </div>
          <div class='my-1'>
            <MemesList />
          </div>
          <NormalSendTab />
        </>
      )}
      {panel('tongchuan', <SttTab />)}
      {panel('gift', <GiftTab />)}
      {panel('ninja', <CopyNinjaTab />)}
      {panel('settings', <SettingsTab />)}
      {panel('about', <AboutTab />)}

      <div class='px-2.5 pb-1.25'>
        <LogPanel />
      </div>
    </ScrollArea>
  )
}

/** Drag handle on the left edge of the right-anchored dialog (drag left grows, right shrinks). */
function ResizeHandle() {
  const onPointerDown = (e: TargetedPointerEvent<HTMLDivElement>) => {
    // Block click-through into the dialog and the host page's own drag/select gesture.
    e.preventDefault()
    e.stopPropagation()

    const startX = e.clientX
    // Anchor on the rendered width, not the raw persisted value, or a clamped stored width makes the first px of drag a no-op.
    const startWidth = clampWidth(dialogWidth.value)
    startPointerDrag(e.currentTarget, e.pointerId, {
      cursor: 'ew-resize',
      onMove: ev => {
        dialogWidth.value = clampWidth(startWidth + startX - ev.clientX)
      },
    })
  }

  return (
    <div
      // z-10 keeps the strip above tab buttons and panels, so it's always grabbable.
      class='absolute top-0 bottom-0 left-0 z-10 w-0.75 cursor-ew-resize select-none hover:bg-ga3 active:bg-ga4'
      // So a touch-drag resizes instead of panning the page.
      style={{ touchAction: 'none' }}
      onPointerDown={onPointerDown}
      title='拖动以调整面板宽度'
    />
  )
}

/** Toggle for the floating configurator; live rooms only, since its tabs read live-room state. */
export function ConfiguratorButton() {
  return (
    <button
      type='button'
      id='laplace-chatterbox-toggle'
      onClick={() => {
        dialogOpen.value = !dialogOpen.value
      }}
      class={cn(STATUS_BAR_BUTTON_CLASS, sendMsg.value ? 'bg-brand' : 'bg-ga6')}
    >
      直播助手
    </button>
  )
}
