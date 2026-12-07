---
"laplace-chatterbox": patch
---

Stop 仅音频 from sitting below 目标延迟, such as 当前延迟 0.60 秒 (近 5 秒最低 0.27) against a 1.00 target while playing at 0.60×. Some B站 CDN edges deliver a room's audio stream slower than real time (one measured 0.80–0.96×), so the buffer kept draining however 自动追帧 paced playback, and what you heard fell further behind the broadcast the longer it played. 仅音频 now notices when its stream loses 3 seconds to real time within 5 minutes and switches to another of the room's audio streams when it has one, logging ⚠️ 仅音频流跟不上直播. After a dropped connection it also now reconnects through a different CDN edge first, as intended; it used to retry the failing edge first because B站 signs a new path into every stream URL.
