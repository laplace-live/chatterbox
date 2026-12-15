import { signal } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

import { Button } from './button'

interface ConfirmOptions {
  title?: string
  body?: ComponentChildren
  confirmText?: string
  /** Viewport point to show the dialog just above, instead of centered. */
  anchor?: { x: number; y: number }
}

const pending = signal<(ConfirmOptions & { resolve: (confirmed: boolean) => void }) | null>(null)

/** Show the confirm dialog; resolves `false` when cancelled or replaced by a newer confirm. */
export function showConfirm(opts?: ConfirmOptions): Promise<boolean> {
  pending.peek()?.resolve(false)
  return new Promise(resolve => {
    pending.value = { ...opts, resolve }
  })
}

export function AlertDialog() {
  const ref = useRef<HTMLDialogElement>(null)
  const p = pending.value

  useEffect(() => {
    const dialog = ref.current
    if (!dialog || !p) return
    dialog.showModal()

    if (p.anchor) {
      const rect = dialog.getBoundingClientRect()
      const x = Math.max(0, Math.min(p.anchor.x - rect.width / 2, window.innerWidth - rect.width))
      const y = Math.max(0, Math.min(p.anchor.y - rect.height - 8, window.innerHeight - rect.height))
      Object.assign(dialog.style, { margin: '0', position: 'fixed', left: `${x}px`, top: `${y}px` })
    } else {
      Object.assign(dialog.style, { margin: '', position: '', left: '', top: '' })
    }
  }, [p])

  if (!p) return null

  const close = (confirmed: boolean) => {
    p.resolve(confirmed)
    pending.value = null
  }

  return (
    <dialog
      ref={ref}
      class='max-w-[320px] rounded-lg border border-solid border-ga4 p-3'
      onCancel={e => {
        e.preventDefault()
        close(false)
      }}
      onClick={e => {
        if (p.anchor && e.target === ref.current) close(false)
      }}
      onKeyDown={e => {
        if (p.anchor && e.key === 'Escape') close(false)
      }}
    >
      {p.title && <p class='mx-0 mt-0 mb-2 break-all'>{p.title}</p>}
      {p.body && <div class='mx-0 mt-0 mb-2 break-all'>{p.body}</div>}
      <div class='flex justify-end gap-2'>
        <Button variant='outline' size='sm' onClick={() => close(false)}>
          取消
        </Button>
        <Button size='sm' onClick={() => close(true)}>
          {p.confirmText ?? '确认'}
        </Button>
      </div>
    </dialog>
  )
}
