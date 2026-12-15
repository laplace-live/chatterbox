import { FoldableInfoItems } from './info-items'
import { StatusBar } from './status-bar'

/** Minimal app surface for `www.bilibili.com/opus/*` pages: the 主播额外信息 status bar items for the post's author. */
export function AppOpus() {
  return (
    <StatusBar>
      <FoldableInfoItems />
    </StatusBar>
  )
}
