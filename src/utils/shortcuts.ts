import type { PreviewShortcutOption, SaveShortcutOption } from '@/types'

export const SAVE_SHORTCUT_OPTIONS: Array<{
  value: SaveShortcutOption
  label: string
  hint: string
}> = [
  { value: 'ctrl+s', label: 'Ctrl + S', hint: 'Save quote (Cmd + S on Mac)' },
  { value: 'ctrl+shift+s', label: 'Ctrl + Shift + S', hint: 'Alternate save shortcut' },
  { value: 'alt+s', label: 'Alt + S', hint: 'Single-hand save shortcut' },
]

export const PREVIEW_SHORTCUT_OPTIONS: Array<{
  value: PreviewShortcutOption
  label: string
  hint: string
}> = [
  { value: 'ctrl+p', label: 'Ctrl + P', hint: 'Open / close document preview' },
  { value: 'ctrl+shift+p', label: 'Ctrl + Shift + P', hint: 'Alternate preview shortcut' },
  { value: 'ctrl+enter', label: 'Ctrl + Enter', hint: 'Quick preview shortcut' },
]

export function formatShortcutLabel(combo?: SaveShortcutOption | PreviewShortcutOption): string {
  switch (combo) {
    case 'ctrl+shift+s':
      return 'Ctrl+Shift+S'
    case 'alt+s':
      return 'Alt+S'
    case 'ctrl+p':
      return 'Ctrl+P'
    case 'ctrl+shift+p':
      return 'Ctrl+Shift+P'
    case 'ctrl+enter':
      return 'Ctrl+Enter'
    case 'ctrl+s':
    default:
      return 'Ctrl+S'
  }
}

export function matchesShortcut(
  event: KeyboardEvent,
  combo: SaveShortcutOption | PreviewShortcutOption,
): boolean {
  const key = event.key.toLowerCase()
  const mod = event.ctrlKey || event.metaKey

  switch (combo) {
    case 'ctrl+s':
      return mod && !event.shiftKey && !event.altKey && key === 's'
    case 'ctrl+shift+s':
      return mod && event.shiftKey && !event.altKey && key === 's'
    case 'alt+s':
      return event.altKey && !mod && !event.shiftKey && key === 's'
    case 'ctrl+p':
      return mod && !event.shiftKey && !event.altKey && key === 'p'
    case 'ctrl+shift+p':
      return mod && event.shiftKey && !event.altKey && key === 'p'
    case 'ctrl+enter':
      return mod && !event.shiftKey && !event.altKey && event.key === 'Enter'
    default:
      return false
  }
}
