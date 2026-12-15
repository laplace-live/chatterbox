import { cn } from 'cn'
import type { ComponentChildren, HTMLAttributes } from 'preact'

/** Layout-only wrapper; each AccordionItem owns its open state. */
export function Accordion({ children }: { children: ComponentChildren }) {
  return <div class='flex flex-col'>{children}</div>
}

export interface AccordionItemProps
  extends Omit<HTMLAttributes<HTMLDetailsElement>, 'class' | 'className' | 'open' | 'onToggle' | 'role'> {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
}

/** Native `<details>`; controlled via `open`, or uncontrolled when it's undefined (`onOpenChange` fires either way). */
export function AccordionItem({ open, onOpenChange, className, children, ...props }: AccordionItemProps) {
  return (
    <details
      open={open}
      onToggle={e => {
        onOpenChange?.(e.currentTarget.open)
      }}
      class={className}
      {...props}
    >
      {children}
    </details>
  )
}

export function AccordionTrigger({ children }: { children: ComponentChildren }) {
  return (
    <summary
      class={cn(
        'sticky top-0 z-10 flex items-center justify-between gap-2',
        'cursor-pointer font-bold select-none',
        'rounded-sm bg-ga1 px-1 py-0.5',
        // Hide disclosure triangle: list-none plus WebKit pseudo-element for Safari.
        'list-none',
        '[&::-webkit-details-marker]:hidden'
      )}
    >
      <span class='min-w-0 flex-1'>{children}</span>
      {/* `[details[open]_&]:` compiles to `details[open] .chevron`. */}
      <svg
        class='shrink-0 transition-transform [details[open]_&]:rotate-180'
        xmlns='http://www.w3.org/2000/svg'
        width='12'
        height='12'
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        stroke-width='3'
        stroke-linecap='round'
        stroke-linejoin='round'
        aria-hidden='true'
      >
        <path d='m6 9 6 6 6-6' />
      </svg>
    </summary>
  )
}

export function AccordionContent({ className, children }: { className?: string; children: ComponentChildren }) {
  return <div class={className}>{children}</div>
}
