'use client'

import { createContext, FC, ReactNode, useContext, useMemo, useState } from 'react'

type CodeView = {
  isLineNumbers: boolean
  isWhitespace: boolean
  setLineNumbers: (isShown: boolean) => void
  setWhitespace: (isShown: boolean) => void
}

const CodeViewContext = createContext<CodeView>({
  isLineNumbers: false,
  isWhitespace: false,
  setLineNumbers: () => {},
  setWhitespace: () => {},
})

/** コードブロックの行番号と空白の記号を出すか */
export const useCodeView = () => useContext(CodeViewContext)

/**
 * コードブロックの表示の切り替えを、同じ本文のすべてのコードブロックで共有する。
 * 設計書ビューア(markdown-design-doc-viewer-embed)と同じく、保存はせず開くたびにオフから始める
 */
export const CodeViewProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [isLineNumbers, setLineNumbers] = useState(false)
  const [isWhitespace, setWhitespace] = useState(false)
  const value = useMemo(
    () => ({ isLineNumbers, isWhitespace, setLineNumbers, setWhitespace }),
    [isLineNumbers, isWhitespace],
  )
  return <CodeViewContext.Provider value={value}>{children}</CodeViewContext.Provider>
}
