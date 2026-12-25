---
'laplace-chatterbox': minor
---

Add an opt-in cross-provider LLM fallback model list in `设置 → LLM 设置`. When enabled, models can be checked directly in each provider's model dropdown to form an ordered fallback list; on quota/rate-limit errors (HTTP 429/402 or explicit quota/balance errors on 400/403), requests step forward to the next model and remember it for the current page session, with an inline status indicator and `重置` button to return to the primary selection.
