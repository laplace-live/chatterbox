/** Bindings to tinyasr's WebAssembly build; the C API is documented in its `include/tinyasr.h`. */

const ERROR_BYTES = 512
/** Beam width of the full-context passes; 0 is the library's default. */
const DEFAULT_BEAM = 0
/** Refreshes the open sentence half as often, for about half the CPU time. */
const LOW_CPU = 1

export interface TinyAsrSession {
  /** Feed 16 kHz mono PCM; returns the resulting event array. */
  push: (samples: Int16Array) => unknown
  /** End the audio; returns the last events. */
  finish: () => unknown
}

interface TinyAsrFiles {
  wasm: ArrayBuffer
  vad: ArrayBuffer
  model: ArrayBuffer
}

/** Load the model and open its only session; everything is freed with the worker. */
export async function createTinyAsrSession(files: TinyAsrFiles, language: string): Promise<TinyAsrSession> {
  const { instance } = await WebAssembly.instantiate(files.wasm, { env: { now: () => performance.now() / 1000 } })
  const { memory } = instance.exports
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('TinyASR: no memory export')

  const call = (name: string, ...args: number[]): number => {
    const fn = instance.exports[name]
    if (typeof fn !== 'function') throw new Error(`TinyASR: no ${name} export`)
    return Number(fn(...args))
  }
  // Views are made per use: growing the memory detaches older ones.
  const readString = (pointer: number): string => {
    const bytes = new Uint8Array(memory.buffer, pointer)
    return new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))
  }
  const readEvents = (pointer: number): unknown => JSON.parse(readString(pointer))
  /** Run `use` on a copy of `bytes` in wasm memory. */
  const withBytes = <T>(bytes: Uint8Array, use: (pointer: number, length: number) => T): T => {
    const pointer = call('tinyasr_alloc', bytes.length)
    new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes)
    const result = use(pointer, bytes.length)
    call('tinyasr_dealloc', pointer, bytes.length)
    return result
  }
  /** Run a constructor that returns NULL and writes the reason on failure. */
  const create = (make: (error: number) => number): number =>
    withBytes(new Uint8Array(ERROR_BYTES), error => {
      const pointer = make(error)
      if (!pointer) throw new Error(`TinyASR: ${readString(error) || 'unknown error'}`)
      return pointer
    })

  // A closure over `files` here would keep the raw model in memory for the whole session.
  const loadModels = ({ model, vad }: TinyAsrFiles): number =>
    create(error =>
      withBytes(new Uint8Array(model), (modelPointer, modelLength) =>
        withBytes(new Uint8Array(vad), (vadPointer, vadLength) =>
          call('tinyasr_load', modelPointer, modelLength, vadPointer, vadLength, error, ERROR_BYTES)
        )
      )
    )
  const models = loadModels(files)
  const session = create(error =>
    withBytes(new TextEncoder().encode(`${language}\0`), code =>
      call('tinyasr_session_new', models, code, call('tinyasr_clock'), DEFAULT_BEAM, LOW_CPU, error, ERROR_BYTES)
    )
  )

  return {
    push: samples => {
      const pcm = Float32Array.from(samples, sample => sample / 0x8000)
      return withBytes(new Uint8Array(pcm.buffer), pointer =>
        readEvents(call('tinyasr_session_push', session, pointer, pcm.length))
      )
    },
    finish: () => readEvents(call('tinyasr_session_finish', session)),
  }
}
