import { expect, test } from 'bun:test'
import * as signals from '@preact/signals'

import type { FertilityData } from './info-status'

import { loadWithMocks } from '../testing/load-with-mocks'
import { BASE_URL } from './const'
import { errorMessage } from './utils'

const loadInfoStatus = (fetch: (url: string) => Promise<Response>) =>
  loadWithMocks<typeof import('./info-status')>(
    new URL('./info-status.ts', import.meta.url),
    { '@preact/signals': signals, './const': { BASE_URL }, './utils': { errorMessage } },
    { fetch }
  )

const record: FertilityData = {
  uid: 42,
  user: null,
  status: 'normal',
  dayInCycle: 10,
  ovulationDay: 14,
  nextPeriod: '2026-12-30',
  effectiveCycleLength: 28,
  effectivePeriodLength: 5,
  dataPoints: 3,
  cyclesElapsedSinceObservation: 0,
  predictionAccuracy: { meanAbsErrorDays: null, meanErrorDays: null, samples: 0 },
  userPreferences: { cycleLength: 28, periodLength: 5 },
  history: [],
}

test('a fetch that throws synchronously still lets the next ensure retry', async () => {
  const urls: string[] = []
  const info = await loadInfoStatus(url => {
    urls.push(url)
    // A page-patched fetch can throw before returning a promise.
    if (urls.length === 1) throw new TypeError('Failed to fetch')
    return Promise.resolve(Response.json(record))
  })
  const { fertilityInfo } = info

  fertilityInfo.ensure(42)
  expect(fertilityInfo.error.value).toBe('Failed to fetch')
  expect(fertilityInfo.loading.value).toBe(false)

  // Reopening the popover calls ensure again.
  fertilityInfo.ensure(42)
  expect(urls).toEqual([`${BASE_URL.LAPLACE_FERTILITY}/42`, `${BASE_URL.LAPLACE_FERTILITY}/42`])
  expect(fertilityInfo.loading.value).toBe(true)
  await Bun.sleep(0)
  expect(fertilityInfo.data.value).toEqual(record)
  expect(fertilityInfo.error.value).toBeNull()
  expect(fertilityInfo.loading.value).toBe(false)
})
