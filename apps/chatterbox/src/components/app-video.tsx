import { StatusBar } from './status-bar'

/** Minimal app surface for `www.bilibili.com/video/*` pages: a link to the video's LAPLACE ICU archive, in a new tab. */
export function AppVideo({ bvid }: { bvid: string }) {
  return (
    <StatusBar>
      <a
        id='laplace-icu-archive'
        href={`https://laplace.icu/v/${bvid}`}
        target='_blank'
        rel='noopener'
        title='在 LAPLACE ICU 查看 / 存档此视频'
        class='inline-flex h-6 cursor-pointer appearance-none items-center rounded border-none bg-brand px-2 text-white no-underline outline-none select-none'
      >
        存档该视频
      </a>
    </StatusBar>
  )
}
