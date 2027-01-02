import { useEffect, useRef, useState } from 'preact/hooks'

import { type DanmakuEvent, danmakuFromMessage, getDanmakuStreamStats } from '../lib/danmaku-stream'
import { getDanmakuUsernameStats } from '../lib/danmaku-username'
import { getLiveMessageStats, onLiveMessage } from '../lib/live-messages'
import { getSelfDanmakuBorderStats } from '../lib/self-danmaku-border'

const RECENT_DANMAKU = 5
const TOP_COMMANDS = 8
const STALE_MS = 60_000

const OK_COLOR = '#36a185'
const WARN_COLOR = '#e8a200'
const ERROR_COLOR = '#f44'

function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds} 秒前` : `${Math.round(seconds / 60)} 分钟前`
}

function describeDanmaku(ev: DanmakuEvent): string {
  const text = ev.isReply && ev.replyUname ? `@${ev.replyUname} ${ev.text}` : ev.text
  const emote = ev.isEmote ? ` [表情 ${ev.emoticonUnique ?? '无 ID'}]` : ''
  return `${ev.uname ?? '?'}：${text}${emote}`
}

/** Status of a feature that wraps B站's danmaku engine; `action` is what it did to `count` danmaku. */
function describeEngineHook(
  hook: { enabled: boolean; patched: boolean; incompatible: boolean },
  action: string,
  count: number
): string {
  if (!hook.enabled) return '未开启'
  if (hook.incompatible) return `B站 弹幕引擎已变化，无法${action}`
  if (hook.patched) return `已接管弹幕引擎，已${action} ${count} 条`
  return '等待 B站 弹幕引擎'
}

/** Live readout of the JSON.parse tap and the danmaku stream, refreshed every second while shown. */
export function LiveMessageDebug() {
  const [now, setNow] = useState(Date.now)
  const recent = useRef<DanmakuEvent[]>([])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    const off = onLiveMessage('DANMU_MSG', msg => {
      const ev = danmakuFromMessage(msg)
      if (ev) recent.current = [ev, ...recent.current].slice(0, RECENT_DANMAKU)
    })
    return () => {
      clearInterval(timer)
      off()
    }
  }, [])

  const tap = getLiveMessageStats()
  const stream = getDanmakuStreamStats()
  const count = (cmd: string) => tap.byCmd.find(([name]) => name === cmd)?.[1] ?? 0
  const idleMs = tap.lastAt === null ? null : now - tap.lastAt

  let status: { color: string; label: string }
  if (!tap.installed) status = { color: ERROR_COLOR, label: '未安装（当前页面不是直播间）' }
  else if (idleMs === null) status = { color: WARN_COLOR, label: '等待数据' }
  else if (idleMs > STALE_MS) status = { color: WARN_COLOR, label: `${formatAgo(idleMs)}起无消息` }
  else status = { color: OK_COLOR, label: '正常' }

  let source: string
  if (!stream.running) source = '未运行（没有功能在读取弹幕）'
  else if (stream.fallbackActive) source = `页面解析回退（已回退 ${stream.fallbackEvents} 条）`
  else if (stream.socketDanmaku > 0) source = 'WebSocket'
  else source = '等待数据'

  const username = getDanmakuUsernameStats()
  const border = getSelfDanmakuBorderStats()

  return (
    <div class='flex flex-col gap-2'>
      <div class='rounded border border-solid border-ga2 bg-ga1 p-2'>
        <div>
          WebSocket 弹幕解析 <span style={{ color: status.color, fontWeight: 600 }}>● {status.label}</span>
        </div>
        <div class='text-ga6'>
          已解析 {tap.commands} 条消息{idleMs !== null && `，最近一条 ${formatAgo(idleMs)}`}
        </div>
        <div class='text-ga6'>
          弹幕 {count('DANMU_MSG')} · 醒目留言 {count('SUPER_CHAT_MESSAGE')} · 醒目留言删除{' '}
          {count('SUPER_CHAT_MESSAGE_DELETE')}
        </div>
        <div class='text-ga6'>
          功能弹幕来源：{source}
          {stream.running && `；聊天行 ${stream.rowsFromSocket} 条匹配连接，${stream.rowsFromDom} 条读自页面`}
        </div>
        <div class='text-ga6'>视频弹幕用户名：{describeEngineHook(username, '显示', username.labelled)}</div>
        <div class='text-ga6'>自己弹幕边框：{describeEngineHook(border, '加框', border.boxed)}</div>
      </div>

      <div>
        <div class='mb-1 font-bold'>最近解析的弹幕</div>
        {recent.current.length === 0 ? (
          <div class='text-ga4'>打开本栏后收到的弹幕会显示在这里</div>
        ) : (
          recent.current.map(ev => (
            <div key={ev.ct ?? describeDanmaku(ev)} class='truncate'>
              {describeDanmaku(ev)}
            </div>
          ))
        )}
      </div>

      {tap.byCmd.length > 0 && (
        <div>
          <div class='mb-1 font-bold'>消息类型</div>
          <div class='font-mono text-[11px] break-all text-ga6'>
            {tap.byCmd
              .slice(0, TOP_COMMANDS)
              .map(([cmd, n]) => `${cmd} ${n}`)
              .join(' · ')}
          </div>
        </div>
      )}

      <div class='text-ga6'>计数一直为 0 时，B站 的验证码可能挡住了弹幕连接，此时页面聊天区也不会更新。</div>
    </div>
  )
}
