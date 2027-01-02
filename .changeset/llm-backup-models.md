---
"laplace-chatterbox": minor
---

Add 备用模型 to 设置 → LLM 大语言模型: an ordered list of backup models, picked from any of your saved 服务商. When the main model fails (out of quota, rate limited, a server or network error, or no reply within 25 seconds), the request moves on to the next model in the list. Every request starts with the main model again, so it takes over as soon as it recovers. This covers AI 润色, +1, 自动融入, 独轮车, 感知忍術 and AI 融入; the 画面识别 caption model and the 自动融入 decision model keep their own settings. 感知忍術 drops a copy that runs about 10 seconds late, so there a backup only helps when the main model fails quickly. The list is empty by default, which leaves fallback off.
