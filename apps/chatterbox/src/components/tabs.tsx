import { cn } from 'cn'

import { copyNinjaStatus } from '../lib/copy-ninja/settings'
import { superChatUnreadCount } from '../lib/live-events'
import { activeTab, aiChatEnabled, autoBlendEnabled, sendMsg, sttRunning } from '../lib/store'

const TABS = [
  { id: 'fasong', label: '发送' },
  { id: 'tongchuan', label: '同传' },
  { id: 'gift', label: '礼物' },
  { id: 'ninja', label: '忍者' },
  { id: 'settings', label: '设置' },
  { id: 'about', label: '关于' },
] as const

export function Tabs() {
  const current = activeTab.value
  const unreadSuperChats = superChatUnreadCount.value

  return (
    // A narrow dialog tightens the tabs, then wraps them, rather than breaking labels into one character a line.
    <div class='border-b-solid @container mb-1.25 flex flex-wrap gap-1 border-b border-b-ga2 px-1'>
      {TABS.map(tab => {
        const isActive = current === tab.id
        return (
          <button
            type='button'
            key={tab.id}
            onClick={() => {
              activeTab.value = tab.id
            }}
            class={cn(
              '-mb-px cursor-pointer bg-transparent px-2 py-1 whitespace-nowrap @max-[270px]:px-1',
              // Zero out the UA button border; active underline aligns with the container's bottom border via -mb-px.
              'border-b-solid border-x-0 border-t-0 border-b',
              isActive ? 'border-b-brand font-bold' : 'border-b-transparent font-normal'
            )}
          >
            {tab.label}
            {tab.id === 'fasong' && sendMsg.value ? ' 🟢' : ''}
            {tab.id === 'fasong' && autoBlendEnabled.value ? ' 🟣' : ''}
            {tab.id === 'fasong' && aiChatEnabled.value ? ' 🟡' : ''}
            {tab.id === 'tongchuan' && sttRunning.value ? ' 🔵' : ''}
            {tab.id === 'ninja' && copyNinjaStatus.value === 'connected' ? ' 🥷' : ''}
            {tab.id === 'gift' && unreadSuperChats > 0 && (
              <span
                class='ml-1 inline-block min-w-4 rounded-full bg-brand px-1 text-center text-[11px] leading-4 font-normal text-white tabular-nums'
                title={`${unreadSuperChats} 条未读醒目留言`}
              >
                {unreadSuperChats > 99 ? '99+' : unreadSuperChats}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
