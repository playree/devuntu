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

/** 新しい要求やホスト側のモード変更があれば、先に送った要求の応答は使わない */
export const createModeRequests = (
  request: (mode: DisplayMode) => Promise<{ mode: DisplayMode }>,
  apply: (mode: DisplayMode) => void,
) => {
  let generation = 0
  return {
    invalidate() {
      generation++
    },
    send(mode: DisplayMode) {
      const id = ++generation
      return request(mode).then(
        (result) => {
          if (id === generation) {
            apply(result.mode)
          }
        },
        () => {},
      )
    },
  }
}
