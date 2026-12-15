import type { BilibiliWbiKeys } from '../types'

import { md5 } from './md5'

/** WBI keys captured by XHR hijack; set when /x/web-interface/nav response is received. */
export let cachedWbiKeys: BilibiliWbiKeys | null = null

/** A key is its image URL's file name without the extension. */
const keyFromUrl = (url?: string) => url?.split('/').pop()?.split('.')[0] ?? ''

if (location.hostname.endsWith('.bilibili.com')) {
  const originalOpen = XMLHttpRequest.prototype.open
  const originalSend = XMLHttpRequest.prototype.send
  const xhrUrls = new WeakMap<XMLHttpRequest, string>()

  XMLHttpRequest.prototype.open = function (
    ...args: [method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null]
  ) {
    const url = args[1]
    xhrUrls.set(this, typeof url === 'string' ? url : url.toString())
    // As given: natively a passed `async` of undefined means sync; only an omitted one defaults to true.
    return Reflect.apply(originalOpen, this, args)
  }

  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    const url = xhrUrls.get(this)
    if (url?.includes('/x/web-interface/nav')) {
      console.log('[LAPLACE Chatterbox] Intercepted request:', url)

      this.addEventListener('load', function () {
        try {
          const data: {
            data?: { wbi_img?: { img_url?: string; sub_url?: string } }
          } = JSON.parse(this.responseText)
          const wbiImg = data?.data?.wbi_img
          if (wbiImg) {
            console.log('[LAPLACE Chatterbox] wbi_img:', wbiImg)
            cachedWbiKeys = { img_key: keyFromUrl(wbiImg.img_url), sub_key: keyFromUrl(wbiImg.sub_url) }
            console.log('[LAPLACE Chatterbox] Extracted WBI keys:', cachedWbiKeys)
          } else {
            console.log('[LAPLACE Chatterbox] Response received but wbi_img not found:', data)
          }
        } catch (err) {
          console.error('[LAPLACE Chatterbox] Error parsing response:', err)
        }
      })
    }

    return originalSend.call(this, body)
  }
}

/** Waits up to 5 s for the XHR hijack to capture the WBI keys; false on timeout. */
export async function waitForWbiKeys(): Promise<boolean> {
  const startTime = Date.now()
  while (!cachedWbiKeys) {
    if (Date.now() - startTime > 5000) return false
    await new Promise(r => setTimeout(r, 100))
  }
  return true
}

// https://s1.hdslb.com/bfs/static/laputa-home/client/assets/vendor.7679ec63.js
const mixinKeyEncTab = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41,
  13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34,
  44, 52,
]

/** `key=value` pairs for `keys` of `params`, with `!'()*` stripped from values. */
function toQuery(params: Record<string, string | number>, keys: string[]): string {
  return keys
    .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key] ?? '').replace(/[!'()*]/g, ''))}`)
    .join('&')
}

/** Adds wts and w_rid to request parameters (WBI signature). */
export function encodeWbi(params: Record<string, string | number>, wbiKeys: BilibiliWbiKeys): string {
  const rawKey = wbiKeys.img_key + wbiKeys.sub_key
  const mixinKey = mixinKeyEncTab
    .map(n => rawKey[n])
    .join('')
    .slice(0, 32)
  const wts = Math.round(Date.now() / 1000)
  const signed = { ...params, wts }
  const wRid = md5(toQuery(signed, Object.keys(signed).sort()) + mixinKey)
  return `${toQuery(params, Object.keys(params))}&w_rid=${wRid}&wts=${wts}`
}
