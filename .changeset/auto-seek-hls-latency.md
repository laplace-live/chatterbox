---
"laplace-chatterbox": patch
---

Stop 自动追帧 from dragging latency far below 目标延迟, such as 当前延迟 0.36 秒 against a 1.50 target while playing at 0.60×. Rooms that B站 serves over HLS deliver the stream in batches of 1–2 seconds, and speeding up after each batch left too little to play through the wait for the next one, so playback kept dropping into the 0.6×/0.3×/0.1× slowdowns. Speed-ups now go by the lowest latency of the last 5 seconds, so 目标延迟 is the level latency stays above; 当前延迟 shows that low as 近 5 秒最低. In these rooms latency now averages about half a second above 目标延迟.

On a slow connection to B站, its player skips stream segments it can't download in time, and the picture froze at each gap, often for several seconds while latency climbed, until B站 jumped past it (sometimes into the next gap). 自动追帧 now jumps such a gap of up to 60 seconds as soon as playback stops at it, and 当前延迟 no longer counts gaps.
