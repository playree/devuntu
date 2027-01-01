'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText } from './copy-text'

/**
 * クリップボードへのコピーと「コピーしました」表示の状態。
 * isCopied は resetMs 後に false へ戻る。
 */
export const useCopyToClipboard = (resetMs = 2000) => {
  const [isCopied, setIsCopied] = useState(false)
  // 表示中に閉じられたモーダルなどでアンマウント後に setState しないよう片付ける
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  /** resetMs を待たずに成功表示を消す */
  const reset = useCallback(() => {
    clearTimeout(timer.current)
    setIsCopied(false)
  }, [])

  /** コピーできたかを返す。失敗時は成功表示を出さない(前回の表示が残っていれば消す)ことで伝える */
  const copy = useCallback(
    async (text: string) => {
      if (!(await copyText(text))) {
        reset()
        return false
      }
      setIsCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setIsCopied(false), resetMs)
      return true
    },
    [reset, resetMs],
  )

  return { isCopied, copy, reset }
}
