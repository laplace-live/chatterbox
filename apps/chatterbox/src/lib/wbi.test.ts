import { describe, expect, test } from 'bun:test'

import { loadWithMocks } from '../testing/load-with-mocks'
import * as md5 from './md5'

const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav'

/** wbi's XHR hijack installed on a stand-in `XMLHttpRequest` that keeps the native `open` async rule. */
async function loadWbi() {
  class FakeXhr {
    async: boolean | null = null
    responseText = ''
    loadListeners: Array<(this: FakeXhr) => void> = []
    // Natively an omitted `async` means true, but a passed one converts to a boolean: undefined is sync.
    open(...args: [method: string, url: string | URL, async?: boolean]) {
      this.async = args.length < 3 || Boolean(args[2])
    }
    send() {}
    addEventListener(_type: 'load', listener: (this: FakeXhr) => void) {
      this.loadListeners.push(listener)
    }
    respond(body: unknown) {
      this.responseText = JSON.stringify(body)
      for (const listener of this.loadListeners) listener.call(this)
    }
  }
  const mod = await loadWithMocks<typeof import('./wbi')>(
    new URL('./wbi.ts', import.meta.url),
    { './md5': md5 },
    { location: { hostname: 'www.bilibili.com' }, XMLHttpRequest: FakeXhr, console: { log() {}, error() {} } }
  )
  return { mod, FakeXhr }
}

describe('XHR hijack', () => {
  test('passes open() arguments through as given', async () => {
    const { FakeXhr } = await loadWbi()
    const omitted = new FakeXhr()
    omitted.open('GET', NAV_URL)
    const explicitUndefined = new FakeXhr()
    explicitUndefined.open('GET', NAV_URL, undefined)

    expect(omitted.async).toBe(true)
    expect(explicitUndefined.async).toBe(false)
  })

  test('captures the WBI keys from the nav reply', async () => {
    const { mod, FakeXhr } = await loadWbi()
    const xhr = new FakeXhr()
    xhr.open('GET', new URL(NAV_URL))
    xhr.send()
    xhr.respond({
      code: 0,
      data: {
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
        },
      },
    })

    expect(mod.cachedWbiKeys).toEqual({
      img_key: '7cd084941338484aae1ad9425b84077c',
      sub_key: '4932caff0ff746eab6f01bf08b70ac45',
    })
  })
})
