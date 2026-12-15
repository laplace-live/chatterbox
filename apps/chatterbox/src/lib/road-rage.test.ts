import { afterEach, describe, expect, test } from 'bun:test'

import { ROAD_RAGE_WINDOW_MS } from './const'
import { applyRoadRageOnSend, previewRoadRageText, resetRoadRageState } from './road-rage'

/** Whether `text` counts as a repeat at `now`: an enabled Road Rage preview inserts the dedup char. */
const isRoadRageRepeat = (text: string, now: number) => previewRoadRageText(text, text, '~', true, now) !== text

/** Start sending `text` at `now` with the `~` dedup char; Road Rage is on and the text is not an emote unless overridden. */
const send = (text: string, now: number, opts: { enabled?: boolean; isEmote?: boolean } = {}) =>
  applyRoadRageOnSend({ original: text, processed: text, char: '~', enabled: true, isEmote: false, now, ...opts })

afterEach(() => {
  resetRoadRageState()
})

describe('road-rage repeat window', () => {
  test('treats same text within 5s as repeat and matches preview', () => {
    expect(ROAD_RAGE_WINDOW_MS).toBe(5000)

    const t0 = 10_000
    const first = send('草', t0)
    first.settle(true, t0)
    expect({ text: first.text, roadRaged: first.roadRaged }).toEqual({ text: '草', roadRaged: false })
    expect(isRoadRageRepeat('草', t0 + 1000)).toBe(true)
    expect(isRoadRageRepeat('草', t0 + 4999)).toBe(true)
    expect(isRoadRageRepeat('草', t0 + 5000)).toBe(false)
    expect(isRoadRageRepeat('别的', t0 + 1000)).toBe(false)

    const preview = previewRoadRageText('草', '草', '~', true, t0 + 2000)
    expect(preview === '~草' || preview === '草~').toBe(true)

    const second = send('草', t0 + 2000)
    second.settle(true, t0 + 2000)
    expect({ text: second.text, roadRaged: second.roadRaged }).toEqual({ text: preview, roadRaged: true })
  })

  test('consecutive repeats within window never reuse the previous insertion slot', () => {
    let now = 10_000
    send('abcd', now).settle(true, now)

    let prevText = ''
    for (let i = 0; i < 20; i++) {
      now += 1000
      const res = send('abcd', now)
      res.settle(true, now)
      expect(res.roadRaged).toBe(true)
      expect(res.text).not.toBe(prevText)
      prevText = res.text
    }
  })

  test('allows clean send once 5s window has elapsed, even if preview ran before expiry', () => {
    const t0 = 10_000
    send('测试', t0).settle(true, t0)

    // User types the repeat at +1s (caching a preview), then waits until +5s to press Enter.
    const earlyPreview = previewRoadRageText('测试', '测试', '~', true, t0 + 1000)
    expect(earlyPreview).toContain('~')

    const tExpired = t0 + 5000
    expect(isRoadRageRepeat('测试', tExpired)).toBe(false)
    expect(previewRoadRageText('测试', '测试', '~', true, tExpired)).toBe('测试')

    const afterExpiry = send('测试', tExpired)
    afterExpiry.settle(true, tExpired)
    expect({ text: afterExpiry.text, roadRaged: afterExpiry.roadRaged }).toEqual({ text: '测试', roadRaged: false })

    const rapidFollowup = send('测试', tExpired + 1000)
    rapidFollowup.settle(true, tExpired + 1000)
    expect(rapidFollowup.roadRaged).toBe(true)
    expect(rapidFollowup.text).toContain('~')
  })

  test('starts 5s window from confirmed POST completion and ignores failed sends', () => {
    const t0 = 10_000
    send('排队', t0).settle(false, t0 + 500)
    expect(isRoadRageRepeat('排队', t0 + 600)).toBe(false)

    // First send starts at t0 + 1000 and stays in the send queue for 4.5s (completing at t0 + 5500).
    const first = send('排队', t0 + 1000)
    expect(first.roadRaged).toBe(false)
    // While still queued past 5s from start, in-flight state keeps repeat detection active.
    expect(isRoadRageRepeat('排队', t0 + 6200)).toBe(true)
    first.settle(true, t0 + 5500)

    // At t0 + 6100 (5.1s after send start, but only 0.6s after POST completion), still within 5s window.
    expect(isRoadRageRepeat('排队', t0 + 6100)).toBe(true)
    const retryAfterSlowPost = send('排队', t0 + 6100)
    expect(retryAfterSlowPost.roadRaged).toBe(true)
    expect(retryAfterSlowPost.text).toContain('~')

    // If a subsequent different send fails, the prior confirmed baseline ('排队' at t0 + 5500) is preserved.
    retryAfterSlowPost.settle(false, t0 + 6500)
    expect(isRoadRageRepeat('排队', t0 + 10_499)).toBe(true)
    expect(isRoadRageRepeat('排队', t0 + 10_500)).toBe(false)
  })

  test('skips emotes and disabled mode while still updating the baseline', () => {
    const t0 = 10_000
    send('official_102', t0, { isEmote: true }).settle(true, t0)
    expect(isRoadRageRepeat('official_102', t0 + 500)).toBe(true)

    const emoteRepeat = send('official_102', t0 + 500, { isEmote: true })
    emoteRepeat.settle(true, t0 + 500)
    expect({ text: emoteRepeat.text, roadRaged: emoteRepeat.roadRaged }).toEqual({
      text: 'official_102',
      roadRaged: false,
    })

    const plainAfterEmote = send('official_102', t0 + 800)
    plainAfterEmote.settle(true, t0 + 800)
    expect(plainAfterEmote.roadRaged).toBe(true)
    expect(plainAfterEmote.text).toContain('~')

    send('普通', t0 + 1000, { enabled: false }).settle(true, t0 + 1000)
    expect(isRoadRageRepeat('普通', t0 + 1500)).toBe(true)

    const disabledRepeat = send('普通', t0 + 1500, { enabled: false })
    disabledRepeat.settle(true, t0 + 1500)
    expect({ text: disabledRepeat.text, roadRaged: disabledRepeat.roadRaged }).toEqual({
      text: '普通',
      roadRaged: false,
    })

    const enabledAfterDisabled = send('普通', t0 + 2000)
    enabledAfterDisabled.settle(true, t0 + 2000)
    expect(enabledAfterDisabled.roadRaged).toBe(true)
    expect(enabledAfterDisabled.text).toContain('~')
  })
})
