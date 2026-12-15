---
"laplace-chatterbox": patch
---

Fix a batch of small bugs:

- 语音识别 with Deepgram or ElevenLabs no longer drops your last words when you stop. Deepgram now gets time to send its final results before the connection closes, and ElevenLabs commits speech it hadn't finalized yet.
- Typing in a 用户备注 right after it autosaves no longer loses the characters you just typed.
- The 独轮车 template preview adds "…" only when the first line is longer than 40 characters, instead of to any line over 10 shown in full.
- A 烂梗库 tag without a colour gets the grey background again.
- Clearing AI 融入's 弹幕最长 field restores its default of 40, not 30.
- AI 融入's status no longer sticks on 准备生成 when speech ends with nothing transcribed, and its 不支持图片 note now matches what is sent when the model name has stray spaces.
- A confirm dialog replaced by a newer one now counts as cancelled, so the earlier action no longer waits forever.
- 拷贝忍者 reports whether the tab is visible correctly after you turn it off and on again.
- Exported settings include every key, and imported notes skip keys that aren't user IDs.
- Settings values only a hand-edited import can produce, such as a negative AI 融入 viewer window, a zero 自动融入 repeat count or a missing 拷贝忍者 source list, no longer freeze or break those features.
- 仅音频 and 自动原画 skip malformed entries in B站's replies instead of failing, and the revived space page of a 注销 account now includes the two profile fields B站's page reads without checking.
- 语音识别 no longer keeps the whole transcript in memory during long sessions.
