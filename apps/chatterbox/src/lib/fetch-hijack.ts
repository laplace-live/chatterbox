import { unsafeWindow } from '$'
import { applyGetInfoByUserDanmakuLength } from './danmaku-limit'
import { applyGetInfoByUserMedal } from './fans-medal-room'
import { liveForbidUnlocked, spaceAccountRestored, spaceBlockUnlocked } from './unlock-status'

/** `relation.attribute` value meaning 拉黑; mutually exclusive with the follow states. */
const BLOCK_ATTRIBUTE = 128

// Matched by `includes` so a query string / version prefix doesn't matter.
const GET_INFO_BY_USER_PATTERN = '/xlive/web-room/v1/index/getInfoByUser'
const ACC_RELATION_PATTERN = '/x/space/wbi/acc/relation'
const ACC_INFO_PATTERN = '/x/space/wbi/acc/info'

/** Pull the numeric `mid` out of an acc/info URL's query (0 if absent). */
function midFromUrl(url: string): number {
  try {
    const mid = new URL(url).searchParams.get('mid')
    const n = mid ? Number(mid) : 0
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/**
 * Synthetic `acc/info` `data` for a 注销 account (real response is `code:-404`,
 * no `data`). Verified-minimum field set: the Vue 3 SPA optional-chains almost
 * everything, but dereferences four parents UNGUARDED, throwing mid-render if
 * absent — `profession.is_show`, `sys_notice.content`, `official.type`, and
 * `birthday` (read via `.match`). Don't trim without re-checking the console
 * for new `Cannot read properties of undefined` throws.
 */
function buildDeletedAccountProfile(mid: number) {
  return {
    mid,
    name: '账号已注销',
    official: { role: 0, title: '', desc: '', type: -1 },
    profession: { name: '', department: '', title: '', is_show: 0 },
  }
}

/** True iff this is one of the URLs we rewrite. */
function shouldHijackUrl(url: string): boolean {
  return url.includes(GET_INFO_BY_USER_PATTERN) || url.includes(ACC_RELATION_PATTERN) || url.includes(ACC_INFO_PATTERN)
}

/**
 * Mutate parsed-JSON `data` in place to clear block flags, recording what was
 * lifted for the status bar. Idempotent, so re-consuming a cloned Response is safe.
 */
// biome-ignore lint/suspicious/noExplicitAny: parsed JSON shape from B站
function applyTransforms(url: string, data: any): void {
  if (url.includes(GET_INFO_BY_USER_PATTERN)) {
    console.log('[LAPLACE Chatterbox] Hijacking getInfoByUser response:', url)
    applyGetInfoByUserDanmakuLength(data, { url })
    applyGetInfoByUserMedal(data, { url })
    const forbid = data?.data?.forbid_live
    liveForbidUnlocked.value = !!forbid?.is_forbid
    if (forbid) {
      forbid.is_forbid = false
      forbid.forbid_text = ''
      console.log('[LAPLACE Chatterbox] Blacklist livestream block removed')
    }
  } else if (url.includes(ACC_RELATION_PATTERN)) {
    console.log('[LAPLACE Chatterbox] Hijacking acc/relation response:', url)
    // `relation` is our block on them, `be_relation` theirs on us. The SPA's
    // content gate trips on either (`blockedType` 1 / 2), so clear both.
    const rel = data?.data?.relation
    const beRel = data?.data?.be_relation
    const iBlockedThem = rel?.attribute === BLOCK_ATTRIBUTE
    const theyBlockedMe = beRel?.attribute === BLOCK_ATTRIBUTE
    if (iBlockedThem) {
      rel.attribute = 0
      console.log('[LAPLACE Chatterbox] relation.attribute reset to 0')
    }
    if (theyBlockedMe) {
      beRel.attribute = 0
      console.log('[LAPLACE Chatterbox] be_relation.attribute reset to 0')
    }
    spaceBlockUnlocked.value = iBlockedThem ? 'me' : theyBlockedMe ? 'them' : null
  } else if (url.includes(ACC_INFO_PATTERN)) {
    // 注销 accounts return `code:-404` with no `data`, so the SPA shows its error page over the surviving
    // contributions; a minimal profile gets past that gate. Always-on: the content is public.
    if (data?.code === -404) {
      const mid = midFromUrl(url)
      console.log('[LAPLACE Chatterbox] Reviving deactivated account space:', mid || url)
      data.code = 0
      data.message = 'OK'
      data.data = buildDeletedAccountProfile(mid)
      spaceAccountRestored.value = 'deleted'
    } else if (data?.code === 0 && (data.data?.silence === 1 || data.data?.control === 1)) {
      // 封禁 accounts return real data with silence/control=1; both gate the
      // content tabs (clearing only `silence` isn't enough), so reset both.
      console.log('[LAPLACE Chatterbox] Reviving banned account space:', midFromUrl(url) || url)
      data.data.silence = 0
      data.data.control = 0
      spaceAccountRestored.value = 'banned'
    } else {
      // SPA nav away from a revived account.
      spaceAccountRestored.value = null
    }
  }
}
/**
 * Patch `Response.prototype.json`/`.text` rather than `window.fetch`: B站's bundle
 * closes over `fetch` at module init. It closes over these methods too, so the real
 * invariant is landing before that bundle initialises — patching before the response
 * is merely *consumed* is not enough, since the call never routes through a layer
 * added after the capture. `document-start` guarantees it; `vite dev`'s async module
 * graph does not (the hijack evaluates ~600ms in, too late to ever be called), so
 * verify these unlocks against a build.
 */
;(() => {
  // The script also runs on the LAPLACE Chat dashboard, whose responses must stay untouched.
  if (!location.hostname.endsWith('.bilibili.com')) return
  console.log('[LAPLACE Chatterbox] fetch-hijack loaded on', location.hostname)
  try {
    const ResponseProto = unsafeWindow.Response.prototype

    const origJson = ResponseProto.json
    ResponseProto.json = async function (this: Response): Promise<unknown> {
      const data = await origJson.call(this)
      const url = this.url
      if (url && data && typeof data === 'object') {
        try {
          applyTransforms(url, data)
        } catch (err) {
          console.error('[LAPLACE Chatterbox] applyTransforms (json) failed:', err)
        }
      }
      return data
    }

    // Covers consumers that hand-roll JSON.parse; non-target URLs pass through.
    const origText = ResponseProto.text
    ResponseProto.text = async function (this: Response): Promise<string> {
      const text = await origText.call(this)
      const url = this.url
      if (url && shouldHijackUrl(url)) {
        try {
          const data = JSON.parse(text)
          applyTransforms(url, data)
          return JSON.stringify(data)
        } catch {
          // Body wasn't JSON (or transform threw); pass through unchanged.
        }
      }
      return text
    }
  } catch (err) {
    console.error('[LAPLACE Chatterbox] Failed to install Response prototype patches:', err)
  }
})()
