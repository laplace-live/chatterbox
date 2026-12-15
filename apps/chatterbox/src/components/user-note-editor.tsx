import { useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'

import { formatDateTime } from '../lib/display-time'
import { appendLog } from '../lib/log'
import { deleteUserNote, getUserNote, setUserNote } from '../lib/user-notes'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'

function clearTimer(timer: { current: number | null }): void {
  if (timer.current !== null) clearTimeout(timer.current)
  timer.current = null
}

/** Local note editor for `uid`; autosaves after 1.5s idle and flushes on blur or unmount under the uid it was typed for. */
export function UserNoteEditor({ uid }: { uid: number }) {
  const stored = getUserNote(uid)
  const storedNote = stored?.note ?? ''
  const draft = useSignal(storedNote)
  const saveStatus = useSignal<'idle' | 'saving' | 'saved'>('idle')

  const debounceTimer = useRef<number | null>(null)
  const savedTimer = useRef<number | null>(null)
  // The stored version the draft last matched, so the editor's own writes never re-hydrate over newer typing.
  const synced = useRef({ uid, updatedAt: stored?.updatedAt })
  const markSynced = () => {
    synced.current = { uid, updatedAt: getUserNote(uid)?.updatedAt }
  }

  // Re-hydrate on uid change or an outside write, such as an import.
  useEffect(() => {
    if (synced.current.uid === uid && synced.current.updatedAt === stored?.updatedAt) return
    synced.current = { uid, updatedAt: stored?.updatedAt }
    draft.value = storedNote
  }, [uid, stored?.updatedAt])

  // Flush on uid-change/unmount, keyed to the captured uid; re-read storage for a live dirty check.
  useEffect(() => {
    return () => {
      clearTimer(debounceTimer)
      clearTimer(savedTimer)
      if (draft.value !== (getUserNote(uid)?.note ?? '')) setUserNote(uid, draft.value)
    }
  }, [uid])

  // No-op when unchanged so a focus-out without edits never bumps `updatedAt`.
  const commit = () => {
    clearTimer(debounceTimer)
    if (draft.value === storedNote) {
      saveStatus.value = 'idle'
      return
    }
    setUserNote(uid, draft.value)
    markSynced()
    saveStatus.value = 'saved'
    clearTimer(savedTimer)
    savedTimer.current = window.setTimeout(() => {
      savedTimer.current = null
      saveStatus.value = 'idle'
    }, 2000)
  }

  const handleInput = (value: string) => {
    draft.value = value
    clearTimer(savedTimer)
    clearTimer(debounceTimer)
    saveStatus.value = value === storedNote ? 'idle' : 'saving'
    debounceTimer.current = window.setTimeout(() => {
      debounceTimer.current = null
      commit()
    }, 1500)
  }

  const handleDelete = () => {
    if (!confirm(`确定删除 UID ${uid} 的备注？此操作无法撤销。`)) return
    clearTimer(debounceTimer)
    deleteUserNote(uid)
    markSynced()
    draft.value = ''
    saveStatus.value = 'idle'
    appendLog(`📝 已删除 UID ${uid} 的备注`)
  }

  return (
    <div class='flex flex-col gap-1'>
      <Textarea
        value={draft.value}
        onInput={e => handleInput(e.currentTarget.value)}
        onBlur={commit}
        placeholder='给这位用户添加备注，支持多行文本，自动保存且仅本地…'
        className='min-h-24'
        rows={4}
      />
      <div class='flex items-center justify-between gap-2'>
        <div class='flex items-center gap-2'>
          <span class='text-ga6'>
            {stored
              ? `上次编辑：${formatDateTime(stored.updatedAt, {
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : '尚未添加备注'}
          </span>
          {saveStatus.value === 'saving' && <span class='text-ga6'>正在保存…</span>}
          {saveStatus.value === 'saved' && <span class='text-brand'>已保存</span>}
        </div>
        {stored && (
          <Button variant='ghost' size='sm' className='text-[red]' onClick={handleDelete}>
            删除
          </Button>
        )}
      </div>
    </div>
  )
}
