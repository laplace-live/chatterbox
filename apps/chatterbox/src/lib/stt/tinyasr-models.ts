/** TinyASR files at pinned revisions. */

export const TINYASR_DEFAULT_BASE_URL = 'https://huggingface.co'
const MODELS_PATH = 'TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models'

export interface TinyAsrAsset {
  /** A `.gz` file is unpacked after download. */
  url: string
  /** Download size. */
  bytes: number
  /** Hash of the unpacked file, so any mirror can serve it. */
  sha256: string
}

/** Single-threaded: B站 pages aren't cross-origin isolated, so WebAssembly threads are unavailable. */
const WASM: TinyAsrAsset = {
  url: 'https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/tinyasr.wasm',
  bytes: 885_977,
  sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
}

type ModelFile = Pick<TinyAsrAsset, 'bytes' | 'sha256'>

const VAD: ModelFile = {
  bytes: 1_936_861,
  sha256: 'f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31',
}

const PACKS = {
  zh: { bytes: 37_248_428, sha256: '77e634e6b16298862169df056b9f279dc9d4fd13f982eccc4f690c86a35e1bdd' },
  yue: { bytes: 39_728_127, sha256: 'a1976fee77ded43003a17bfd6c77645b264c79b3d09543e2bb07d26fa648132c' },
  'en-ru-uk': { bytes: 33_400_935, sha256: '78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69' },
  ja: { bytes: 38_764_152, sha256: 'a26b9d0a81371d26fd8bb53feff6488051496d9843da86a74f5838dc560b6da8' },
  ko: { bytes: 37_771_646, sha256: 'e35c44fd5da9f41daed7a7a2f18ef5cf3c00946a828de698258a28dce367dc4b' },
} satisfies Record<string, ModelFile>

interface TinyAsrLanguage {
  /** Language code the model knows. */
  value: string
  label: string
  pack: keyof typeof PACKS
}

/** A session takes exactly one language; the model has no auto-detection. */
export const TINYASR_LANGUAGES: readonly [TinyAsrLanguage, ...TinyAsrLanguage[]] = [
  { value: 'zh-Hans', label: '中文（简体）', pack: 'zh' },
  { value: 'zh-Hant', label: '中文（繁体）', pack: 'zh' },
  { value: 'yue', label: '粤语', pack: 'yue' },
  { value: 'en', label: 'English', pack: 'en-ru-uk' },
  { value: 'ja', label: '日本語', pack: 'ja' },
  { value: 'ko', label: '한국어', pack: 'ko' },
]

/** The language entry for `code`; the first one for an unknown code. */
export function tinyAsrLanguageOf(code: string | undefined): TinyAsrLanguage {
  return TINYASR_LANGUAGES.find(l => l.value === code) ?? TINYASR_LANGUAGES[0]
}

/** Files a session needs; `baseUrl` is a Hugging Face mirror root, '' for Hugging Face itself. */
export function tinyAsrAssets(
  pack: keyof typeof PACKS,
  baseUrl: string
): Record<'wasm' | 'vad' | 'model', TinyAsrAsset> {
  const root = `${baseUrl.trim().replace(/\/+$/, '') || TINYASR_DEFAULT_BASE_URL}/${MODELS_PATH}`
  return {
    wasm: WASM,
    vad: { ...VAD, url: `${root}/silero_vad.onnx.gz` },
    model: { ...PACKS[pack], url: `${root}/${pack}.tzf.gz` },
  }
}
