import { cn } from 'cn'
import type { ButtonHTMLAttributes } from 'preact'

const SIZE_CLASS = {
  sm: 'px-1.5 py-px min-h-[18px]',
  default: 'px-2.5 py-1 min-h-6',
  icon: 'p-0 w-6 h-6',
}

// Preflight disabled: needs explicit `border-solid`, else width-only `border` renders nothing.
const VARIANT_CLASS = {
  default: 'bg-brand text-white border border-solid border-brand',
  destructive: 'bg-transparent text-danger border border-solid border-danger',
  outline: 'bg-transparent text-inherit border border-solid border-ga4',
  ghost: 'bg-transparent text-inherit border border-solid border-transparent',
}

// `className` re-declared as plain `string` so it flows into cn(); inherited Preact `Signalish<string | undefined>` can't.
export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size' | 'class' | 'className'> {
  variant?: keyof typeof VARIANT_CLASS
  size?: keyof typeof SIZE_CLASS
  className?: string
}

export function Button({
  variant = 'default',
  size = 'default',
  type = 'button',
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      class={cn(
        'inline-flex items-center justify-center shadow-sm',
        'gap-1 rounded',
        'cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
        'leading-[1.2]',
        'box-border whitespace-nowrap select-none',
        'transition',
        '[&:not(:disabled):hover]:brightness-[.96]',
        '[&:not(:disabled):active]:brightness-[.9]',
        SIZE_CLASS[size],
        VARIANT_CLASS[variant],
        className
      )}
      data-variant={variant}
      data-size={size}
      {...props}
    >
      {children}
    </button>
  )
}
