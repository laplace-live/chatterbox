---
"laplace-chatterbox": patch
---

Stop 自动追帧 from clicking when it changes the playback speed, in video and 仅音频 alike. Chrome plays audio untouched at exactly 1× and time-stretches it at any other speed, and every switch between the two drops or splices a few milliseconds of sound. The new 减少变速杂音（不追帧时以 0.99× 播放） option in 设置 → 播放器追帧, on by default, rests at 0.99× instead of 1×, so speed changes never leave the stretcher; 当前播放速度 then shows 0.99× at rest. With 页面在后台时继续追帧 off, a background tab no longer freezes at whatever speed it had when you switched away (such as 1.3×): it holds latency with inaudible 0.99×/1.01× nudges, or plain 1× with the new option off.
