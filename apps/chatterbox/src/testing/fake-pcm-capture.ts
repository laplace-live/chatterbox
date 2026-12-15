/** `pcm-capture` stand-in for STT engine tests: bundle it in place of the real module, or `mock.module` it. */

import type { PcmCapture, PcmCaptureOptions } from '../lib/stt/pcm-capture'

export const PCM_SAMPLE_RATE = 16000
export const PCM_FRAME_SAMPLES = 4096

export interface CaptureState {
  starts: number
  stops: number
  /** Options of the latest start. */
  options: PcmCaptureOptions | null
  /** Holds starts open until it settles, like a pending mic prompt. */
  gate: Promise<void> | null
  /** Set once a gated start's signal aborts. */
  aborted: boolean
  /** Reject a gated start once its signal aborts, instead of waiting out the gate. */
  rejectOnAbort: boolean
  /** Fail every start with this. */
  rejectWith: Error | null
}

const initialState = (): CaptureState => ({
  starts: 0,
  stops: 0,
  options: null,
  gate: null,
  aborted: false,
  rejectOnAbort: false,
  rejectWith: null,
})

/** Records starts and steers them; each bundled load gets its own. */
export const captureState = initialState()

/** Restore the defaults, for an instance shared across tests through `mock.module`. */
export function resetCaptureState(): void {
  Object.assign(captureState, initialState())
}

export async function startPcmCapture(options: PcmCaptureOptions): Promise<PcmCapture> {
  captureState.starts++
  captureState.options = options
  if (captureState.rejectWith) throw captureState.rejectWith
  const { gate } = captureState
  if (gate) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        captureState.aborted = true
        if (captureState.rejectOnAbort) reject(new DOMException('Aborted', 'AbortError'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      gate.then(() => {
        options.signal?.removeEventListener('abort', onAbort)
        resolve()
      }, reject)
    })
  }
  return {
    stop: () => {
      captureState.stops++
    },
  }
}
