import { type ComponentChild, render } from 'preact'

import { unsafeWindow } from '$'
import css from './styles.css?inline'
import './lib/fetch-hijack'
import './lib/live-room-hijack'

import { AppOpus } from './components/app-opus'
import { AppRoom } from './components/app-room'
import { AppSpace } from './components/app-space'
import { AppVideo } from './components/app-video'
import { LAPLACE_CHAT_HOSTS } from './lib/const'
import { infoCurrentUid, infoOpusMeta } from './lib/info-status'
import { startLaplaceChatBridge } from './lib/laplace-chat/page-bridge'
import { installShadowKeyboardGuard } from './lib/shadow-keyboard-guard'
import { extractBvid, extractOpusAuthorUid, extractOpusPubDate, extractRoomNumber, whenDomReady } from './lib/utils'

// B站 SSR globals probed at startup; `unknown` since we only presence-check or defensively traverse them.
declare global {
  interface Window {
    __NEPTUNE_IS_MY_WAIFU__?: unknown
    __INITIAL_STATE__?: unknown
  }
}

// Browsers ignore `@property` inside shadow roots, which breaks Tailwind v4's `--tw-*` composites (shadow, transform, …)
// there, so register just those blocks once in the document.
function registerTailwindProperties() {
  const markerId = 'laplace-chatterbox-tw-properties'
  if (document.getElementById(markerId)) return

  const propertyRules = css.match(/@property[^{]+\{[^}]*\}/g)
  if (!propertyRules) return

  const style = document.createElement('style')
  style.id = markerId
  style.textContent = propertyRules.join('\n')
  ;(document.head ?? document.documentElement).appendChild(style)
}

/** Render `tree` in a shadow root, so Tailwind utilities stay scoped to it, once <body> exists. */
function mount(tree: ComponentChild): void {
  // Runs at document-start, so <body> may not exist yet; defer until it does.
  if (!document.body) {
    const observer = new MutationObserver(() => {
      if (!document.body) return
      observer.disconnect()
      mount(tree)
    })
    observer.observe(document.documentElement, { childList: true })
    return
  }

  const host = document.createElement('div')
  host.id = 'laplace-chatterbox-host'
  const root = host.attachShadow({ mode: 'open' })
  // Page/extension key handlers can't see focus inside the shadow root, so keep them from hijacking our keystrokes.
  installShadowKeyboardGuard(root)

  registerTailwindProperties()

  const style = document.createElement('style')
  style.textContent = css
  root.appendChild(style)

  const app = document.createElement('div')
  root.appendChild(app)
  document.body.appendChild(host)
  render(tree, app)
}

const { hostname } = location

// Activity shells embed the real room in a same-origin `/blanc/<id>` iframe and the script runs in both, so mount in one
// frame only (no double send loops / hijacks): `/blanc/<id>` always, other room paths only on a real room.
if (hostname === 'live.bilibili.com' && extractRoomNumber(location.href) !== undefined) {
  if (/^\/blanc\/\d+/.test(location.pathname)) {
    mount(<AppRoom />)
  } else {
    whenDomReady(() => {
      // Activity shells expose `__BILIACT_*` SSR globals; some `/5555` ones define `__NEPTUNE_IS_MY_WAIFU__` too.
      const isActivityShell = Object.keys(unsafeWindow).some(key => key.startsWith('__BILIACT_'))
      if (!isActivityShell && unsafeWindow.__NEPTUNE_IS_MY_WAIFU__) mount(<AppRoom />)
    })
  }
} else if (hostname === 'space.bilibili.com') {
  // Pre-seed uid from the `/${uid}` path so the popover has identity before render;
  // legacy /space/uid forms won't match and fall back to "正在解析".
  const uid = Number(location.pathname.match(/^\/(\d+)/)?.[1])
  if (Number.isFinite(uid)) infoCurrentUid.value = uid
  mount(<AppSpace />)
} else if (hostname === 'www.bilibili.com') {
  const bvid = extractBvid(location.href)
  if (bvid) {
    // Only mount with a BV id; legacy `av` links have nothing to archive.
    mount(<AppVideo bvid={bvid} />)
  } else if (location.pathname.startsWith('/opus/')) {
    // Opus URLs carry a post id, not the uid; read the author from the SSR snapshot and mount only once it resolves.
    whenDomReady(() => {
      const state = unsafeWindow.__INITIAL_STATE__
      const uid = extractOpusAuthorUid(state)
      if (uid) {
        infoCurrentUid.value = uid
        // Provenance for the 魔法期 "贡献数据" link, only knowable on the opus page.
        infoOpusMeta.value = {
          source: location.origin + location.pathname,
          date: extractOpusPubDate(state) ?? null,
        }
        mount(<AppOpus />)
      }
    })
  }
} else if ([...LAPLACE_CHAT_HOSTS, 'localhost', '127.0.0.1'].includes(hostname)) {
  // LAPLACE Chat dashboard: no UI, only the bridge relaying its sends to a live-room tab. Loopback is
  // reached only through a user-added @match, for testing against a local dashboard.
  startLaplaceChatBridge()
}
