/** ホストの情報(テーマ・余白・高さ・表示モードなど)を覚え、画面の見た目に反映する */

import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'

/** 全画面との切り替えで、ホストが大きさを決め終えるまでの時間。VS Code は途中で一度小さくする(実測で約 0.3 秒) */
const SWITCHING_MS = 1000

export const createHostContext = (root: HTMLElement) => {
  let current: McpUiHostContext = {}
  let switchingTimer: ReturnType<typeof setTimeout> | undefined

  const apply = (context: McpUiHostContext) => {
    current = { ...current, ...context }
    if (context.theme) {
      applyDocumentTheme(context.theme)
    }
    if (context.styles?.variables) {
      applyHostStyleVariables(context.styles.variables)
    }
    if (context.styles?.css?.fonts) {
      applyHostFonts(context.styles.css.fonts)
    }
    const isFullscreen = current.displayMode === 'fullscreen'
    const { dataset } = document.documentElement
    const displayMode = current.displayMode ?? 'inline'
    if (dataset.displayMode && dataset.displayMode !== displayMode) {
      dataset.switching = ''
      clearTimeout(switchingTimer)
      switchingTimer = setTimeout(() => delete dataset.switching, SWITCHING_MS)
    }
    dataset.displayMode = displayMode
    // インラインでも値を渡すホスト(Claude)があるが、そこではホストの枠の中に収まっている
    const insets = isFullscreen ? current.safeAreaInsets : undefined
    document.body.style.padding = insets
      ? [insets.top, insets.right, insets.bottom, insets.left].map((inset) => `${inset}px`).join(' ')
      : ''
    // 全画面では画面の高さいっぱいに広げる(`style.css`)。切り替えたときに大きさを送り直さないホストでは、インラインの上限が残っている
    const size = isFullscreen ? undefined : current.containerDimensions
    const maxHeight = size && ('height' in size ? size.height : size.maxHeight)
    root.style.maxHeight = maxHeight ? `${maxHeight}px` : ''
    root.style.setProperty('--view-max-height', maxHeight ? `${maxHeight}px` : null)
  }

  return {
    get current() {
      return current
    },
    /** 届いた項目だけを変える */
    apply,
  }
}
