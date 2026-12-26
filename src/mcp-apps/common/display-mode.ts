/** 表示モード(インライン・全画面)の切り替えの判断(DOM と SDK に依存しない) */

export type DisplayMode = 'inline' | 'fullscreen' | 'pip'

/** 画面が使うモード。ここに無いモードに、ホストは切り替えない */
export const DISPLAY_MODES: readonly DisplayMode[] = ['inline', 'fullscreen']

/** 帯のボタンで頼むモード。ホストが切り替えられないときは undefined(ボタンを出さない) */
export const nextDisplayMode = ({
  displayMode,
  availableDisplayModes,
}: {
  displayMode?: DisplayMode
  availableDisplayModes?: readonly DisplayMode[]
}): DisplayMode | undefined => {
  const next = displayMode === 'fullscreen' ? 'inline' : 'fullscreen'
  return availableDisplayModes?.includes(next) ? next : undefined
}
