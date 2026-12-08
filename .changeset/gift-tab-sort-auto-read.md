---
"laplace-chatterbox": patch
---

Add sort order toggle, scroll position restoration, and post-relay auto-read to the 礼物 tab:

- **Sort order switch (`默认（越老越在上）` / `最新（新发在最上）`)**: show oldest items first by default (`'asc'`) and allow switching to newest-first (`'desc'`) from the `⋯` menu without disturbing gift combo folding; also preserve the scroll position when switching tabs or reopening the panel.
- **Auto-mark Super Chats read (`发送后自动标为已读`)**: enabled by default in the `⋯` menu; marks a 醒目留言 read once `relaySuperChat` finishes sending every segment, updating the tab badge, IndexedDB and other open tabs.
