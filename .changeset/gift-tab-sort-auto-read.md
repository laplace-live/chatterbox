---
"laplace-chatterbox": patch
---

Add sort order toggle, scroll position restoration, and post-relay auto-read to the 礼物 tab:

- **Chronological sort toggle (`按时间正序（最早在前）`)**: switch between newest-first (default) and oldest-first from the `⋯` menu without disturbing gift combo folding, and preserve the scroll position when switching tabs or reopening the panel.
- **Auto-mark Super Chats read (`发送后自动标为已读`)**: enabled by default in the `⋯` menu; marks a 醒目留言 read once `relaySuperChat` finishes sending every segment, updating the tab badge, IndexedDB and other open tabs.
