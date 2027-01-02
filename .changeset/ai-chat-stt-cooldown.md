---
'laplace-chatterbox': minor
---

Add 语音冷却 to AI 融入高级设置, to keep AI 融入 from answering nearly every sentence while the streamer keeps talking. After it answers something the streamer said (or proposes a candidate for it), it waits that many seconds before the next answer (0, the default, turns this off). 自动冷却（按弹幕速率） picks 10 to 60 seconds from how fast chat is moving instead, shorter in busier rooms. What the streamer says during the cooldown is kept (the newest 200 characters) and answered when it ends. 每 N 条弹幕触发 waits as well while such speech is pending, but runs as usual if the streamer is quiet; 立即生成 never waits. The status line counts the cooldown down.

AI 融入 also no longer misses what the streamer says while an answer is being generated if they then go quiet.
