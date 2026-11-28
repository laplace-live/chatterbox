---
"laplace-chatterbox": minor
---

Read danmaku from B站's own WebSocket messages instead of the chat list, falling back to the chat list only when those messages stop arriving. Emotes, 大表情 included, now get 偷 and +1 on chat rows and in the player's right-click menu, but only when this account can send them; an emote the account can't use is blocked instead of being posted as plain text, and 充电 `upower_[…]` emotes are recognized too. 自动融入 can now follow emotes. A new 调试 section in 设置 shows whether the WebSocket parsing works.
