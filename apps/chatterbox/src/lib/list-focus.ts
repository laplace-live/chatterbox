/** Move focus among `list`'s `itemSelector` items on ArrowDown/ArrowUp (wrapping), Home and End; other keys pass. */
export function moveListFocus(e: KeyboardEvent, list: ParentNode | null, itemSelector: string): void {
  const items = Array.from(list?.querySelectorAll<HTMLElement>(itemSelector) ?? [])
  const at = e.target instanceof HTMLElement ? items.indexOf(e.target) : -1
  // Keys from anything else in the list, such as a field, keep their default.
  if (at === -1) return
  const last = items.length - 1
  const targets: Partial<Record<string, number>> = {
    ArrowDown: at >= last ? 0 : at + 1,
    ArrowUp: at <= 0 ? last : at - 1,
    Home: 0,
    End: last,
  }
  const next = targets[e.key]
  if (next === undefined) return
  e.preventDefault()
  items[next]?.focus()
}
