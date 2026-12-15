import { FoldableInfoItems } from './info-items'
import { StatusBar } from './status-bar'
import { UnlockChip } from './unlock-chip'

/** Minimal app surface for `space.bilibili.com`; live-only modules stay out, as they'd crash without a live room. */
export function AppSpace() {
  return (
    <StatusBar>
      <UnlockChip />
      <FoldableInfoItems />
    </StatusBar>
  )
}
