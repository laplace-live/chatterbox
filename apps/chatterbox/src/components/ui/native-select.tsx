import { cn } from 'cn'
import type { SelectHTMLAttributes } from 'preact'

// Drop native `size` (makes a multi-line listbox) to avoid clashing with shadcn `size` props.
export interface NativeSelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'class' | 'className' | 'role'> {
  className?: string
}

export function NativeSelect({ className, children, ...props }: NativeSelectProps) {
  return (
    <select
      class={cn(
        'box-border',
        // Right-side padding leaves room for the native dropdown arrow.
        'py-px pr-1 pl-0.5',
        'rounded border border-solid border-ga4',
        'bg-bg1 text-inherit',
        'min-h-5 leading-none outline-none',
        'cursor-pointer disabled:cursor-not-allowed disabled:opacity-60',
        'transition',
        'focus:border-brand',
        className
      )}
      {...props}
    >
      {children}
    </select>
  )
}
