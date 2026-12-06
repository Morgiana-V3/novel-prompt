export function activeModalDialog(): HTMLDialogElement | undefined {
  return (
    document.activeElement?.closest<HTMLDialogElement>('dialog:modal') ??
    Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal')).at(-1)
  )
}

/** 原生模态框和全屏看图器先于普通页面，再查找该层内已显示的子弹层。 */
export function topShortcutOverlay(): HTMLElement | undefined {
  const surface = activeModalDialog() ?? document.querySelector<HTMLElement>('.image-viewer')
  const overlays = (surface ?? document).querySelectorAll<HTMLElement>(
    'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [popover="auto"]:popover-open, .sk-mask, .sp-mask, .task-panel, .history-menu, .theme-select-menu',
  )
  return (
    Array.from(overlays)
      .reverse()
      .find((element) => element.getClientRects().length > 0) ??
    surface ??
    undefined
  )
}
