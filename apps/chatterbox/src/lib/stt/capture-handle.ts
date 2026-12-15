import { type PcmCapture, type PcmCaptureOptions, startPcmCapture } from './pcm-capture'

/** PCM capture that `stop()` ends at any point: a pending start aborts, and a capture arriving after it stops at once. */
export function createCaptureHandle(opts: Omit<PcmCaptureOptions, 'signal'>) {
  const abort = new AbortController()
  let capture: PcmCapture | null = null
  return {
    /** Start capturing: `onStarted` runs once audio flows, `onError` on failure; neither runs after `stop()`. */
    start: (onError: (err: unknown) => void, onStarted?: () => void): void => {
      void startPcmCapture({ ...opts, signal: abort.signal })
        .then(started => {
          if (abort.signal.aborted) {
            started.stop()
            return
          }
          capture = started
          onStarted?.()
        })
        .catch(err => {
          if (!abort.signal.aborted) onError(err)
        })
    },
    stop: (): void => {
      abort.abort()
      capture?.stop()
      capture = null
    },
  }
}
