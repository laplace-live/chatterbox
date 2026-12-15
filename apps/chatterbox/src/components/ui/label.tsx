import { cn } from 'cn'
import type { LabelHTMLAttributes } from 'preact'

export interface LabelProps extends Omit<LabelHTMLAttributes<HTMLLabelElement>, 'class' | 'className'> {
  // Explicit (not `peer-disabled`) because our checkbox nests the input inside the label.
  disabled?: boolean
  className?: string
}

export function Label({ htmlFor, disabled, className, children, ...props }: LabelProps) {
  return (
    <label
      htmlFor={htmlFor}
      class={cn(
        'shrink-0 leading-none select-none',
        // `!` so disabled wins over any cursor set by consumers via `className`.
        disabled && 'cursor-not-allowed! text-ga4',
        className
      )}
      {...props}
    >
      {children}
    </label>
  )
}
