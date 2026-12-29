import type { ComponentChildren } from 'preact'

import { GITHUB_URL, PROJECT_URL } from '../lib/const'
import { DECISION_DEFAULT_HOSTS } from '../lib/decision-model'
import { VERSION } from '../lib/version'
import { Separator } from './ui/separator'

interface ExternalService {
  name: string
  host: string
  url?: string
  trigger: string
  description: string
}

const EXTERNAL_SERVICES: ExternalService[] = [
  {
    name: 'AI 弹幕审核',
    host: 'edge-workers.laplace.cn',
    url: 'https://edge-workers.vrp.moe/docs#tag/utilities/POST/laplace/chat-audit',
    trigger: '启用「AI 规避」功能时',
    description:
      '当弹幕发送失败且开启了 AI 规避功能后，脚本会将弹幕文本发送至此服务进行敏感词检测，并尝试自动替换敏感词后重新发送。',
  },
  {
    name: '云端替换规则',
    host: 'workers.vrp.moe',
    url: 'https://laplace.live/chatterbox/replacement',
    trigger: '在设置中启用「云端规则替换」后自动同步',
    description:
      '从云端获取由社区维护的弹幕敏感词替换规则。该功能默认关闭，需在设置页手动开启；开启后会立即同步一次，并每 10 分钟自动同步一次。',
  },
  {
    name: '烂梗列表',
    host: 'workers.vrp.moe',
    url: 'https://laplace.live/chatterbox/memes',
    trigger: '在「烂梗库」面板中勾选「开启烂梗库」后',
    description:
      '从 LAPLACE Live! 服务获取烂梗列表。该功能默认关闭，需在「烂梗库」面板左上角手动勾选开启；开启后每 30 秒自动刷新一次，复制或发送烂梗时会向服务报告使用次数。',
  },
  {
    name: 'LLM API（用户自定义）',
    host: '用户在设置中配置',
    trigger: '在设置中点击「刷新」获取模型列表，或使用对应的 AI 功能时调用',
    description:
      '兼容 OpenAI API 的大语言模型服务，由用户自行配置 API 地址与 API Key。脚本会向用户填写的地址发送请求，请确保该地址可信。',
  },
  {
    name: '决策模型 API',
    host: `${DECISION_DEFAULT_HOSTS.join(' / ')}（默认，可自定义）`,
    trigger:
      '在「自动融入」中勾选「决策模型判断是否发送」后弹幕达到触发条件时，或在设置「决策模型」中点击「刷新列表」时',
    description:
      '将候选弹幕、近期弹幕文本（最多 20 条，不含 UID 与昵称）以及所选判断预设发送至用户配置的决策服务商，由其判断是否发送。该功能默认关闭；请求不携带 Cookie，请确保所填地址可信。',
  },
  {
    name: 'Soniox 语音识别',
    host: 'stt-rt.soniox.com / api.soniox.com',
    url: 'https://soniox.com',
    trigger: '选择 Soniox 并使用语音转录或刷新模型列表时',
    description:
      '通过 WebSocket 直连 Soniox 实时语音识别云服务，将音频流实时转录为文字；开启实时翻译后，还会翻译为目标语言。API Key 通过 WebSocket 子协议（Sec-WebSocket-Protocol）在握手时传递。需要提供 Soniox API Key。',
  },
  {
    name: 'ElevenLabs 语音识别',
    host: 'api.elevenlabs.io',
    url: 'https://elevenlabs.io',
    trigger: '将转录供应商切换为 ElevenLabs 并使用语音转录功能时',
    description:
      '通过 WebSocket 连接 ElevenLabs Scribe 实时语音识别服务，将音频流实时转换为文字。连接前会先用 API Key 申请一个有效期 15 分钟的一次性令牌（避免在 WebSocket 上暴露 API Key）。需要提供 ElevenLabs API Key。',
  },
  {
    name: 'ElevenLabs 实时翻译',
    host: 'api.elevenlabs.io',
    url: 'https://elevenlabs.io/docs/api-reference/realtime-translation/v-1-translation-realtime',
    trigger: '选择 ElevenLabs Realtime Translation 并开始同传时',
    description:
      '将音频通过 WebSocket 发送至企业实时翻译服务，接收原文与译文。需要企业 Authorization Token 和 Voice ID；服务生成的音频不会播放。',
  },
  {
    name: 'Gladia 转录与同传',
    host: 'api.gladia.io',
    url: 'https://gladia.io',
    trigger: '选择 Gladia 并启动语音会话时',
    description: '使用 API Key 创建语音会话，通过 WebSocket 发送音频。开启同传后，同时接收原文与目标语言译文。',
  },
  {
    name: 'Gemini 转录与同传',
    host: 'generativelanguage.googleapis.com（或自定义接口地址）',
    url: 'https://ai.google.dev/gemini-api/docs/live-api/live-translate',
    trigger: '选择 Google AI Studio 并启动语音会话或刷新模型列表时',
    description:
      '向所配置的 Gemini 服务发送 API Key；语音会话通过 WebSocket 发送音频。Transcribe 模型返回原文，Live Translate 模型返回原文与译文，生成的音频不会播放。',
  },
  {
    name: 'OpenAI 实时翻译',
    host: 'api.openai.com',
    url: 'https://developers.openai.com/api/docs/guides/realtime-translation',
    trigger: '选择 OpenAI 实时翻译并开始同传时',
    description: '使用 API Key 申请临时会话凭据，再通过 WebSocket 发送音频并接收译文。服务生成的音频不会播放。',
  },
  {
    name: 'Deepgram 语音识别',
    host: 'api.deepgram.com',
    url: 'https://deepgram.com',
    trigger: '将转录供应商切换为 Deepgram 并使用语音转录功能时',
    description:
      '通过 WebSocket 连接 Deepgram 实时语音识别服务，将音频流实时转换为文字。API Key 通过 WebSocket 子协议（Sec-WebSocket-Protocol）在握手时传递，不经过普通请求头，也无需令牌兑换。需要提供 Deepgram API Key。',
  },
  {
    name: '本地 / OpenAI 兼容语音识别',
    host: '用户自行填写的服务地址',
    url: 'https://github.com/ggml-org/whisper.cpp',
    trigger: '将转录供应商切换为「本地 / OpenAI 兼容」并使用语音转录功能时',
    description:
      '将音频按静音切分成片段，逐段以 WAV 上传到你在「服务地址」中填写的兼容接口。转录使用 /audio/transcriptions；开启英文翻译后，OpenAI 兼容模式使用 /audio/translations，whisper.cpp 模式使用翻译参数。默认指向本机 127.0.0.1，音频不出本机；若改为云端地址（如 Groq、OpenAI），音频将发送至该服务商。API Key 可留空。',
  },
  {
    name: 'TinyASR 本机语音识别',
    host: 'huggingface.co（或自定义下载源） / cdn.jsdelivr.net',
    url: 'https://huggingface.co/TelegramMessenger/TinyASR',
    trigger: '将转录供应商切换为 TinyASR 并开始转录时，下载尚未缓存的文件',
    description:
      '从 Hugging Face（或你填写的下载源）下载语音识别模型，从 jsDelivr 下载 WebAssembly 运行库，校验后缓存在浏览器中。识别在本机完成，音频不会上传。无需 API Key。',
  },
  {
    name: 'mpegts.js',
    host: 'unpkg.com',
    url: 'https://github.com/xqq/mpegts.js',
    trigger: '首次启用仅音频模式时',
    description:
      '从 unpkg CDN 按需加载 mpegts.js 流媒体库，用于解析 bilibili 直播的纯音频流，仅在首次切换为仅音频播放时下载（选择「仅音频」，或「自适应音频」在页面转入后台后自动切换）。',
  },
  {
    name: '主播公会 / MCN 信息',
    host: 'workers.vrp.moe',
    url: 'https://laplace.live/chatterbox/streamer-info',
    trigger: '在设置中开启「显示公会信息」或「显示 MCN 信息」后，右下角状态栏显示对应信息时',
    description:
      '向 LAPLACE Live! 服务发送当前主播的 UID，获取该主播在 bilibili 的历史公会与 MCN 归属记录。两个开关共享同一个接口，开启其中任意一个即会触发请求。数据按 UID 在页面内存中缓存，刷新页面后会重新获取。',
  },
  {
    name: '主播魔法期数据',
    host: 'workers.vrp.moe',
    url: 'https://laplace.live/chatterbox/streamer-info',
    trigger: '在设置中开启「显示魔法期」后，右下角状态栏显示对应信息时',
    description:
      '向 LAPLACE Live! 服务发送当前主播的 UID（直播间页面为主播 UID，个人空间页面为页面 UID），获取该主播的魔法期记录与预测。仅在开启对应开关后才会请求，数据按 UID 在页面内存中缓存，刷新页面后会重新获取。',
  },
]

function ExternalLink({ href, children }: { href: string; children: ComponentChildren }) {
  return (
    <a href={href} target='_blank' rel='noopener' class='text-link no-underline'>
      {children}
    </a>
  )
}

export function AboutTab() {
  return (
    <>
      <div class='my-2 pb-4'>
        <div class='mb-2 font-bold'>LAPLACE Chatterbox 直播助手</div>
        <div class='flex flex-col text-ga6'>
          <span>版本: {VERSION}</span>
          <span>
            作者: <ExternalLink href='https://laplace.live'>LAPLACE Live!</ExternalLink>
          </span>
          <span>许可证: AGPL-3.0</span>
          <span>
            源代码: <ExternalLink href={GITHUB_URL}>GitHub</ExternalLink>
          </span>
          <span>
            使用文档: <ExternalLink href={PROJECT_URL}>Subspace Institute 亚空间研究所</ExternalLink>
          </span>
        </div>
      </div>

      <Separator />

      <div class='my-2 pb-4'>
        <div class='mb-2 font-bold'>隐私说明</div>
        <div class='mb-3 text-ga6'>本脚本在运行时可能会与以下外部服务通信。不同功能触发的请求不同，请按需启用。</div>

        <div class='flex flex-col gap-3'>
          {EXTERNAL_SERVICES.map(service => (
            <div key={service.name} class='rounded bg-ga1s p-2'>
              <div class='mb-1 font-bold'>
                {service.url ? <ExternalLink href={service.url}>{service.name}</ExternalLink> : service.name}
              </div>
              <div class='mb-1 font-mono text-sm text-ga6'>{service.host}</div>
              <div class='mb-1'>
                <span class='text-brand'>触发条件:</span> {service.trigger}
              </div>
              <div class='text-ga6'>{service.description}</div>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
