import { cn } from 'cn'

// Preflight is disabled here, so a bare `border` renders nothing without an explicit `*-solid` style.
const SEPARATOR_CLASS = 'shrink-0 bg-transparent border-0 border-ga2 w-full h-0 border-t border-t-solid'

/** Decorative horizontal divider; a plain `<div>` (not `<hr />`) to avoid user-agent margin in flex/grid layouts. */
export function Separator({ className }: { className?: string }) {
  return <div role='none' class={cn(SEPARATOR_CLASS, className)} />
}
