// Page hotkey handlers see a field in our shadow root as the bare host and hijack typing, so bare printable keys stop
// propagating at `window` capture (ahead of document handlers); never `preventDefault`, so the character still lands.

function isEditable(el: Element | null): boolean {
  if (!el) return false
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return true
  return el instanceof HTMLElement && el.isContentEditable
}

/** True for a bare printable keystroke (no modifier) — what page hotkeys grab. */
function isTypingKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  // Single-code-unit `key` = printable char; named keys (Escape, …) are longer.
  return e.key.length === 1
}

/** Wire the guard for `root`. Listeners are never removed — the host lives for the page's lifetime. */
export function installShadowKeyboardGuard(root: ShadowRoot): void {
  const guard = (e: KeyboardEvent): void => {
    if (isTypingKey(e) && isEditable(root.activeElement)) e.stopPropagation()
  }

  // keypress/keyup covered too so a handler latching on either can't slip through.
  window.addEventListener('keydown', guard, true)
  window.addEventListener('keypress', guard, true)
  window.addEventListener('keyup', guard, true)
}
