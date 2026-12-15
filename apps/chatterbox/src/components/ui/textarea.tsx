import { cn } from 'cn'
import type { TextareaHTMLAttributes } from 'preact'

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'class' | 'className'> {
  className?: string
}

export function Textarea({ className, ...props }: TextareaProps) {
  return (
    <textarea
      class={cn(
        'box-border w-full',
        'px-1 py-0.5',
        'rounded border border-solid border-ga4',
        'bg-bg1 text-inherit',
        'leading-[1.4] outline-none',
        'min-h-10 resize-y',
        // Stay native inside a ScrollArea, whose `scrollbar-color` would otherwise inherit.
        '[scrollbar-color:auto]',
        'cursor-text disabled:cursor-not-allowed disabled:opacity-60',
        'transition',
        'focus:border-brand',
        className
      )}
      {...props}
    />
  )
}
