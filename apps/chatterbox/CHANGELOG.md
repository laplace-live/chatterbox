# laplace-chatterbox

## 5.8.0

### Minor Changes

- 0361559: Danmaku on the video now show who sent them, as `21 username: content`: the sender's 粉丝勋章 level in the medal's color, then their name in B站's color for their 大航海 level. Viewers without a medal show as `username: content`. It's on by default; 设置 → 功能切换 → 在视频弹幕上显示用户名 turns it off or changes the format, which can use `{username}`, `{content}`, `{level}` (medal level) and `{medal}` (medal name). Names also show on emotes, replies, top and bottom danmaku, and your own sends. 设置 → 调试 shows whether it's working.

## 5.7.0

### Minor Changes

- c17e48f: Add 语音冷却 to AI 融入高级设置, to keep AI 融入 from answering nearly every sentence while the streamer keeps talking. After it answers something the streamer said (or proposes a candidate for it), it waits that many seconds before the next answer (0, the default, turns this off). 自动冷却（按弹幕速率） picks 10 to 60 seconds from how fast chat is moving instead, shorter in busier rooms. What the streamer says during the cooldown is kept (the newest 200 characters) and answered when it ends. 每 N 条弹幕触发 waits as well while such speech is pending, but runs as usual if the streamer is quiet; 立即生成 never waits. The status line counts the cooldown down.
  
  AI 融入 also no longer misses what the streamer says while an answer is being generated if they then go quiet.
- 30c5a16: Add 备用模型 to 设置 → LLM 大语言模型: an ordered list of backup models, picked from any of your saved 服务商. When the main model fails (out of quota, rate limited, a server or network error, or no reply within 25 seconds), the request moves on to the next model in the list. Every request starts with the main model again, so it takes over as soon as it recovers. This covers AI 润色, +1, 自动融入, 独轮车, 感知忍術 and AI 融入; the 画面识别 caption model and the 自动融入 decision model keep their own settings. 感知忍術 drops a copy that runs about 10 seconds late, so there a backup only helps when the main model fails quickly. The list is empty by default, which leaves fallback off.
- 01f64c0: 设置 → 功能切换 has a new switch for recording paid events (醒目留言, 礼物, 大航海, 红包 and 天选) in the 礼物 tab. It's on by default and applies to every room and open tab. While it's off, nothing new is saved, but existing records can still be searched, marked, sent and cleaned up. The 礼物 tab shows a notice with a 恢复记录 button so a pause isn't forgotten.

## 5.6.0

### Minor Changes

- 8cf35dd: Clicking a username in the 礼物 tab, or a winner's name in a 红包 or 天选 result, now opens LAPLACE Chat's user menu instead of going straight to their B站 space. It shows the user's avatar, gender, UID, 关注 and 粉丝 counts, verification and bio. From it you can add a 用户备注, filter the list to that user (筛选该用户), or open their 哔哩哔哩空间 or LAPLACE user page. Click the name or UID to copy it. Masked viewers in anonymous rooms get the menu too, with only the filter. The list holds still while the menu is open. `uid:` in the search box now matches whole UIDs only, so `uid:2` no longer finds every UID containing a 2. It also finds the 红包 and 天选 results that user won.
- 2077d25: Add [TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) to 同传's 服务商 list: speech recognition that runs in your browser, so audio never leaves your computer and no API Key is needed. It shows text as you speak, adds punctuation, and splits danmaku where a sentence ends. Languages: 中文（简体／繁体）, 粤语, English, 日本語, 한국어. The first use of a language downloads its model (about 40 MB), which the browser then caches. Set 下载源 to a mirror if you can't reach Hugging Face. TinyASR only transcribes; it can't translate.

## 5.5.2

### Patch Changes

- 9369637: Fix a batch of small bugs:
  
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

## 5.5.1

### Patch Changes

- 27b2e8d: Keep the 礼物 tab's time tooltip open while you hover it. It used to close whenever anything on the page scrolled, so B站's chat list closed it with every new danmaku, and a gift combo's row closed it with every new hit. It now closes only once its row moves, such as when the list scrolls.

## 5.5.0

### Minor Changes

- 56a4a3c: Add 为自己发送的弹幕显示边框 to 设置 → 功能切换 (off by default). When on, danmaku from your account get the same box on the video as ones sent from B站's own input box, including danmaku sent through Chatterbox (常规发送, 悬浮输入框, +1, 独轮车) and from another tab or device. The box is drawn when B站 broadcasts the danmaku back, not when it's sent, so a danmaku that never comes back doesn't show up. 设置 → 调试 shows whether the box is working and how many danmaku got it.

## 5.4.3

### Patch Changes

- 63b772d: The 礼物 tab keeps its scroll position when you switch tabs or close the panel, instead of jumping back to the top. Its ⋯ menu now follows LAPLACE Chat's: 隐藏已读, 倒序 to flip the order, 事件排序 with 按时间排序 or 按价格排序 (highest first), 全部标为已读, and 隐藏金额 ≤ ¥N 的礼物, a field and slider that hide 礼物 worth at most that much (0, the default, hides none). 发送后自动标为已读, at the bottom and on by default, marks a 醒目留言 read once 发送 has posted all of it.

## 5.4.2

### Patch Changes

- eed5c0f: Stop 仅音频 from sitting below 目标延迟, such as 当前延迟 0.60 秒 (近 5 秒最低 0.27) against a 1.00 target while playing at 0.60×. Some B站 CDN edges deliver a room's audio stream slower than real time (one measured 0.80–0.96×), so the buffer kept draining however 自动追帧 paced playback, and what you heard fell further behind the broadcast the longer it played. 仅音频 now notices when its stream loses 3 seconds to real time within 5 minutes and switches to another of the room's audio streams when it has one, logging ⚠️ 仅音频流跟不上直播. After a dropped connection it also now reconnects through a different CDN edge first, as intended; it used to retry the failing edge first because B站 signs a new path into every stream URL.

## 5.4.1

### Patch Changes

- 295c30d: Stop 自动追帧 from dragging latency far below 目标延迟, such as 当前延迟 0.36 秒 against a 1.50 target while playing at 0.60×. Rooms that B站 serves over HLS deliver the stream in batches of 1–2 seconds, and speeding up after each batch left too little to play through the wait for the next one, so playback kept dropping into the 0.6×/0.3×/0.1× slowdowns. Speed-ups now go by the lowest latency of the last 5 seconds, so 目标延迟 is the level latency stays above; 当前延迟 shows that low as 近 5 秒最低. In these rooms latency now averages about half a second above 目标延迟.

  On a slow connection to B站, its player skips stream segments it can't download in time, and the picture froze at each gap, often for several seconds while latency climbed, until B站 jumped past it (sometimes into the next gap). 自动追帧 now jumps such a gap of up to 60 seconds as soon as playback stops at it, and 当前延迟 no longer counts gaps.
- b1d6aae: Stop 自动追帧 from clicking when it changes the playback speed, in video and 仅音频 alike. Chrome plays audio untouched at exactly 1× and time-stretches it at any other speed, and every switch between the two drops or splices a few milliseconds of sound. The new 减少变速杂音（不追帧时以 0.99× 播放） option in 设置 → 播放器追帧, on by default, rests at 0.99× instead of 1×, so speed changes never leave the stretcher; 当前播放速度 then shows 0.99× at rest. With 页面在后台时继续追帧 off, a background tab no longer freezes at whatever speed it had when you switched away (such as 1.3×): it holds latency with inaudible 0.99×/1.01× nudges, or plain 1× with the new option off.

## 5.4.0

### Minor Changes

- 736249b: The 礼物 tab now records paid gifts, 大航海, 红包 and 天选 with their winners, alongside 醒目留言, in the same LAPLACE Chat event format. Buttons above the list show or hide each kind, and the choice is remembered. The search box uses LAPLACE Chat's dashboard syntax, such as `uid:123`, `price:>=30` or `-type:gift`, and the ? in it lists the rules. 隐藏已读 and 全部标为已读 moved into the ⋯ menu next to the search box. A gift combo appears as one row with its total, and a sender's name opens their B站 space in a new tab. 红包 and 天选 results list their winners, also linked, when you click 中奖. Times read as in LAPLACE Chat's list, like `3 分钟前` or `2 天前`, and hovering one shows the exact time in your time zone and in GMT+8. Free gifts aren't recorded, 清理 covers every kind, and the tab badge still counts only unread 醒目留言. In a narrow panel, the tab names no longer break into one character per line.

### Patch Changes

- 9357d10: The 礼物 tab now stores 醒目留言 in the event format LAPLACE Chat uses, including the sender's avatar, fan medal and the other details B站 sends with each one. Entries saved by earlier versions are converted when the page loads and keep their read, sent and deleted marks.
- 5356c5e: Notices about restrictions the script lifts now appear as a green lock in the status bar at the bottom right instead of inside B站's page: 拉黑已解锁 and 屏蔽已解锁 in live rooms, and the 拉黑, 注销 and 封禁 banners on space pages. Click the lock to see what was lifted; when you blocked the user yourself, it links to 黑名单管理.

## 5.3.0

### Minor Changes

- 82f1749: Add 强制使用中国标准时间（GMT+8） to 设置 → 功能切换 (off by default). When on, every absolute time Chatterbox shows uses China Standard Time instead of the browser's time zone: 醒目留言 times and their tooltips in the 礼物 tab, 云端规则's 最后同步, a user note's 上次编辑, 画面识别's 最新记录, the 导出于 time when importing settings or notes, and the time in exported file names. Open panels switch as soon as the setting changes. 魔法期's 下次预计 date no longer shows a day early in time zones west of UTC.

## 5.2.0

### Minor Changes

- bf6c32e: Read danmaku from B站's own WebSocket messages instead of the chat list, falling back to the chat list only when those messages stop arriving. Emotes, 大表情 included, now get 偷 and +1 on chat rows and in the player's right-click menu, but only when this account can send them; an emote the account can't use is blocked instead of being posted as plain text, and 充电 `upower_[…]` emotes are recognized too. 自动融入 can now follow emotes. A new 调试 section in 设置 shows whether the WebSocket parsing works.
- 4a154cf: Add a 礼物 tab that lists the 醒目留言 (Super Chats) of the room you are watching. They are kept in this browser, so the list survives page reloads, and each room only shows its own. Each entry is tinted by price. Double-click an entry to mark it read or unread, tick 隐藏已读 to hide read ones, or use 全部已读. 发送 posts the message as 【】-wrapped danmaku, split when it is long, and marks the entry 已发送; sending it again asks first. Entries B站 removes are marked 已被删除. 清理 deletes stored entries for this room or every room, either all of them or only those older than 3, 7 or 30 days. Only 醒目留言 that arrive while the page is open are recorded.

## 5.1.1

### Patch Changes

- f717c40: Remember the 仅音频 volume and mute across page reloads. The audio-only volume slider and mute button now save into B站's own player volume setting, which the room starts from on the next load, so the level you set comes back in audio-only and in video alike.

## 5.1.0

### Minor Changes

- 7e9ea93: Let the LAPLACE Chat dashboard send superchats as danmaku through Chatterbox: with the new 允许控制台通过本脚本发送弹幕 setting on (设置 → 功能切换 → LAPLACE Chat 控制台, off by default), the dashboard's 作为弹幕发送 menu item hands the superchat's text to the tab where that live room is open, which sends it as the logged-in account through the same send queue, replacement rules and AI 规避 as 常规发送, wrapping every segment in 【】 and splitting at the room's length cap. Superchats relayed back to back go out one after another without interleaving their segments, and Copy Ninja mirrors don't copy them. To bridge the two pages through userscript storage, the userscript now also runs on the dashboard's sites (chat.laplace.live, chat-dev.laplace.live, chat.vrp.moe, laplace.chat), where it adds no UI and leaves the page's network responses alone; cookies never leave the browser. Settings backups skip the bridge's temporary state.

## 5.0.1

### Patch Changes

- 25c939c: Move audio-only volume slider and controls (`AudioOnlyControls`) into the fold group (`StatusBarFold`) in live rooms so they collapse and expand together with streamer info items.

## 5.0.0

### Major Changes

- 8c72340: Let AI 融入 see the stream with the new 画面识别 settings (off by default). Frames are sampled locally from the player. In the default 直接看图 mode they're uploaded only when AI 融入 is about to generate: up to a few frames from the moment the streamer or chat is reacting to, one frame for a static picture, and none when nothing changed since the last upload. The model keeps a short note of what it saw, and those notes also reach 自动融入's decision model and YOLO polish. 画面描述 mode instead sends frames to a separate vision model on scene changes, about every 45 seconds and before AI 融入 rounds, turning them into text for chat models that can't take images. An experimental mode sends a short silent clip instead of frames. Vision pauses in background tabs, 仅音频 mode, or when the picture stalls.

### Minor Changes

- 6e69fba: Add Perplexity Decisions (`pplx-decider-latest`, `POST /v1/decisions`), OpenAI Decisions (`gpt-6-luna`, `POST /v1/decisions` with a single `predicate` question whose instructions carry `trueCriteria` / `falseCriteria`, since predicates have no `criteria` field) and Cloudflare Workers AI (`@cf/cloudflare/clef` on an account-scoped `…/accounts/{account_id}/ai` base that also accepts a pasted `…/ai/run/@cf/cloudflare/<model>` URL, with the REST `result` envelope unwrapped) as decision providers; rename the TypeSafe protocol to System One（TypeSafe 及兼容服务）, since Vercel AI Gateway, Liquid AI, 阿里云百炼, Ollama and other `POST /systemone` services speak it too (the stored `typesafe` id is unchanged, so saved profiles and settings backups keep working); move the OpenRouter default model from the pinned `typesafe/jev-1.13` to the `~typesafe/jev-latest` alias, leaving saved profiles on their model; report a `refusal` answer as 决策模型拒绝判断该弹幕 instead of an invalid send decision; and hide the model picker and 刷新列表 for providers without a decision-model list (Perplexity, OpenAI, Cloudflare), keeping the 模型 ID field.
- 868aa98: Add the 读空气融入 persona to AI 融入. It follows what recent viewer chat is saying and copies the room's length, slang, punctuation and mood, joining a running wave as it is instead of inventing a line of its own, and skips when there's nothing to follow or the room turns hostile. Existing users find it appended to their AI 融入 prompt list once.

  Across all personas, AI 融入 now treats the speech transcript only as a hint of what the streamer is talking about: speech recognition mishears words and turns Japanese or English into similar-sounding Chinese, so replies no longer quote it and take specific names and terms from viewer chat or the picture instead. Replies also stay consistent with the persona's own earlier messages, including review-mode candidates: a candidate you edit counts as the text actually sent, and one you skip no longer counts as said. AI 融入 also keeps the newest viewer messages that fit its context budget instead of dropping the whole viewer chat block when a busy room overflows it, and shows a taller 候选弹幕 list.

## 4.13.1

### Patch Changes

- 25a0461: Raise the floating danmaku input box and the 粉丝勋章 switcher to the 13px text the configurator and status bar popovers use (secondary details to 11px), and grow the box's default height to 84px and its minimum to 66px so the draft still shows two full lines by default and one at the minimum.

## 4.13.0

### Minor Changes

- cbdf19c: Add an optional floating danmaku input box for live rooms (Settings → 功能切换) that shares 常规发送's draft and send pipeline, can be moved and resized with its position remembered across reloads, and is shown or hidden from an icon-only status bar toggle next to the 视频 picker. Both composers gain a fans medal switcher beside 表情, drawn like B站's own medals (level colors, lit state, guard icon) and showing the medal displayed in the current room; its list loads more as you scroll, can load everything for search, and links to each streamer's space and live room and to B站's 我的勋章 page. Both composers also polish with Alt+Enter, and 常规发送 moves YOLO and its prompt picker to their own row.

### Patch Changes

- 3f0e83b: Give the configurator, popovers and nested lists slim, theme-tinted scrollbars through a shared `ScrollArea`: every configurator tab (or the whole window when 优化布局 is off), the 表情 picker's package tabs and emote grid, dropdown comboboxes, the 粉丝勋章 switcher, 烂梗库, replacement rules, 自动融入 blacklists, 同传 transcripts and AI 融入's 候选弹幕 / 最近决策. Text boxes keep their native scrollbars.

## 4.12.1

### Patch Changes

- 937e977: Reuse `FoldableInfoItems` in `AppSpace` (`space.bilibili.com`) and `AppOpus` (`www.bilibili.com/opus/*`) so the status bar's 主播信息 items fold away to the right on space and opus pages too, sharing the remembered fold state with live rooms.

## 4.12.0

### Minor Changes

- f7100bc: Add Google AI Studio (`Gemini Decisions API` / `gemini-decision-1`) as the default new decision provider (`POST /v1beta/decisions` and `GET /v1beta/models` with `x-goog-api-key` auth, reverse-proxy base URL support, and `prompt_feedback.block_reason` handling), and upgrade decision presets across Google AI Studio, TypeSafe, and OpenRouter Decisions to structured `noul` `instructions` plus optional `trueCriteria` / `falseCriteria` boundary fields mapped to each protocol's native `criteria` wire keys (`true_description` / `false_description` on Gemini, `true` / `false` on TypeSafe and OpenRouter), with curated default presets (`串子`, `暖男`, `拉踩`, `安全跟风`), automatic v1 preset migration, and a `恢复默认` preset action.

## 4.11.0

### Minor Changes

- f01d52f: Fold the status bar's 主播信息 items (魔法期 / 公会 / MCN / 用户备注) away to the right with a chevron beside the 视频 picker, and remember the last fold state across rooms and reloads.

## 4.10.0

### Minor Changes

- e3e88ef: Redesign the bottom-right status bar: split the 「ⓘ」 主播额外信息 popover into separate 魔法期 / 公会 / MCN / 用户备注 items that show their current value (fertility status, current guild and MCN name, first note line) directly on the bar with full details in each item's own popover, keep the audio-only volume slider always visible beside the mute button so hovering no longer shifts the mute target, and collapse the bar to icon-only items (with a vertical hover volume slider) whenever the expanded bar would overflow the viewport.

## 4.9.4

### Patch Changes

- c9949ba: Drop the `gateway.ai.cloudflare.com` URL rewrite for Google AI Studio (Gemini Live) STT and update the 接口地址 hint to recommend a reverse proxy (such as a Cloudflare Worker forwarding to `generativelanguage.googleapis.com`), since Cloudflare AI Gateway's Realtime WebSocket endpoint requires `cf-aig-authorization` and omits `Sec-WebSocket-Protocol` from its `101 Switching Protocols` response, causing browsers to fail the handshake per RFC 6455 §4.1.

## 4.9.3

### Patch Changes

- ce11d72: Count `getDanmakuUnits` per Unicode code point rather than UTF-16 code unit so single-codepoint astral emojis (`U+10000..U+10FFFF`) weigh `2` half-width units (`1 字`, up to 40 per 80-unit danmaku) instead of `4` units (`2 字`), and use grapheme count for the 常规发送 character counter.

## 4.9.2

### Patch Changes

- 95ae8e4: Support audio-only mode (`仅音频` / `自动音频`) in low-viewer rooms without server-side video transcodes (`accept_qn: [10000]`), walk all available codec slots (`codec=0,1`), and automatically fail over to backup CDN hosts when the primary edge fails or times out.

## 4.9.1

### Patch Changes

- 6bb3257: Limit 路怒模式 (`normalSendRoadRage`) repeat detection to a 5-second window (`ROAD_RAGE_WINDOW_MS = 5000`) so identical manual messages sent after Bilibili's duplicate-filter interval expires are posted cleanly without injecting an invisible character.

## 4.9.0

### Minor Changes

- 2d7d13c: Add a 「获取网页声音」 (`__web_audio__`) audio input option across all 7 STT providers to capture live-player audio (`#lc-audio-only-stream` or streaming `#live-player video`) directly via `HTMLMediaElement.captureStream()` with stereo-to-mono downmixing and event-driven hot-swapping across audio-only toggles and stream reloads, and migrate Soniox STT from the runtime `@soniox/client` CDN bundle to a direct WebSocket + `AudioWorklet` PCM16 implementation sharing the unified capture pipeline.

## 4.8.0

### Minor Changes

- 023881d: Auto-detect the viewer's per-room danmaku unit limit from Bilibili's `getInfoByUser` response (`data.property.danmu.length`, fallback `80` half-width units = `40` 字) and measure/split danmaku with Bilibili's `utilDanmuLength` weights (printable ASCII = 1, BMP non-ASCII = 2, astral emoji = 4) across 常规发送, 独轮车, 烂梗库, 自动融入, 拷贝忍者, and AI规避 without GM migrations, display full-width 字 (`40`) in 独轮车's optional `autoSendMaxLength` override, and show a live `x 条` segment count in 常规发送 when an input will split into multiple messages.

## 4.7.1

### Patch Changes

- 74c61e4: Keep independent AI chat echo markers from dispatch through engine restarts, so queued sends do not suppress viewer messages and cancelling one send does not expose another send's delayed echo.

## 4.7.0

### Minor Changes

- 73b5e61: feat: Google AI Studio as a 同传 speech-to-text provider over the Gemini Live API, using an AI Studio API key; the model defaults to `gemini-3.5-transcribe-live` and can be typed or picked from the account's model list, an optional API address routes it through a Cloudflare AI Gateway (with gateway authentication off) or a reverse proxy where Google is unreachable, and the Live API's ~10-minute connection limit is bridged by reconnecting at a pause mid-session
- 2c03e47: Add model-aware simultaneous translation to the shared 同传 tab: Gladia live translation, Gemini Live Translate, ElevenLabs enterprise Realtime Translation, OpenAI Realtime Translation, and English translation through compatible Whisper backends. Preserve transcription-only modes and existing Soniox settings, distinguish original transcripts from translated output, and send the selected output as danmaku.

## 4.6.1

### Patch Changes

- f3d1962: fix: LLM requests (model list and chat completions) now go through the userscript manager instead of the page's `fetch`, so OpenAI-compatible providers that block cross-origin browser requests (e.g. Gemini, Kimi, MiniMax, StepFun, Mistral, Zhipu GLM, Tencent Hunyuan) work; the first request to a new API host may show the manager's cross-origin permission prompt

## 4.6.0

### Minor Changes

- 8d5846f: feat: 贡献烂梗 in the chat-item menu (after the 自动融入 blacklist toggles) and the player danmaku right-click menu (after 偷弹幕, with +1模式 on) opens the laplace.live contribution form prefilled with the current streamer and that danmaku

## 4.5.1

### Patch Changes

- 7e949ec: refactor: simplify Copy Ninja; mirrors read real tab visibility even when an anti-AFK script fakes it, and 独轮车 no longer piles up abort listeners over a long run
- 40e48bd: fix: stopping 独轮车, 自动融入 or AI 融入 now cancels messages still waiting to send, a manual send preempts an automatic one waiting out the rate-limit gap, a non-zero code from Bilibili counts as a failed send, and network or CSRF errors are no longer reported as shield-word hits

## 4.5.0

### Minor Changes

- d5ba5ff: feat: 感知忍術 (Kanchi Ninjutsu) for Copy Ninja mirrors: instead of copying the master verbatim, a mirror can reword each action through its own LLM with a dedicated prompt (设置 → LLM 提示词 → 感知忍術); emotes are still copied as-is

## 4.4.1

### Patch Changes

- 07fd0c4: chore: update @soniox/client to 2.4.0 (and its CDN build), cn to 0.5.0 and @types/bun to 1.4.3

## 4.4.0

### Minor Changes

- 67eed99: feat: 拷贝忍者 (Copy Ninja) multi-account mirroring: sends from a master account are copied by mirror accounts in other browsers through kakashi-server, with per-mirror action toggles, decay (random skip + delay) and room following
