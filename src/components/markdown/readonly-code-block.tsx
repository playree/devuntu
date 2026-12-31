'use client'

import type { CodeToken } from '@/lib/markdown-code'
import { cn } from '@heroui/react'
import { CSSProperties, FC, useEffect, useMemo, useState } from 'react'
import { CodeBlockToolbar } from './code-block-toolbar'
import { CodeLines } from './code-lines'
import { useCodeView } from './code-view-context'

/**
 * 色付けと空白の記号を出す最大文字数。パースと token・空白ごとの span の生成はメインスレッドで一度に行うため、
 * 長いログなどを貼った本文で画面が固まらないよう、超えたら素のコードのまま出す
 */
const DECORATE_MAX_LENGTH = 50_000

type Highlighted = { code: string; language: string; tokens: CodeToken[] | undefined }

/**
 * 表示用のフェンスドコード。言語の指定があれば色付けする。
 *
 * 色付けの処理(CodeMirror の言語定義とパーサー)は言語付きのブロックがあるときだけ読み込む。
 * 読み込むまでは素のコードを出し、印刷用ページが待てるよう目印を付けておく(useWhenRendered)。
 * 対応していない言語・長すぎるコード・失敗したときは素のコードのまま。
 *
 * 行番号と空白の記号は、出すときだけ行・空白ごとの要素を作る(長いコードの表示を重くしない)。
 */
export const ReadOnlyCodeBlock: FC<{ code: string; language?: string }> = ({ code, language }) => {
  const { isLineNumbers, isWhitespace: isWhitespaceSelected } = useCodeView()
  const isDecoratable = code.length <= DECORATE_MAX_LENGTH
  const isWhitespace = isWhitespaceSelected && isDecoratable
  const [highlighted, setHighlighted] = useState<Highlighted>()
  const shouldHighlight = !!language && isDecoratable

  useEffect(() => {
    if (!language || !shouldHighlight) {
      return
    }
    let cancelled = false
    import('./code-highlight')
      .then(({ highlight }) => highlight(code, language))
      .catch(() => undefined)
      .then((tokens) => {
        if (!cancelled) {
          setHighlighted({ code, language, tokens })
        }
      })
    return () => {
      cancelled = true
    }
  }, [code, language, shouldHighlight])

  const current = highlighted?.code === code && highlighted.language === language ? highlighted : undefined
  const isLoading = shouldHighlight && !current

  const tokens = current?.tokens
  const linesTokens = useMemo(() => tokens ?? [{ text: code, className: '' }], [tokens, code])

  return (
    <div className='group/code relative'>
      <pre
        // 横スクロール中も先頭行を選択できるよう、ボタンがある画面だけ上に余白を取る
        className={cn(
          '[@media_screen]:has-[+[data-export-exclude]]:pt-10 [@media_screen_and_(hover:none)]:has-[+[data-export-exclude]]:pt-12',
          language && `language-${language}`,
        )}
        data-markdown-loading={isLoading || undefined}
      >
        <code
          // 番号と記号(絶対配置)を、横スクロールするコードに追従させる
          className={isLineNumbers || isWhitespace ? 'relative' : undefined}
          data-line-numbers={isLineNumbers || undefined}
          style={
            isLineNumbers
              ? ({ '--code-line-digits': String(code.split('\n').length).length } as CSSProperties)
              : undefined
          }
        >
          {isLineNumbers || isWhitespace ? (
            <CodeLines tokens={linesTokens} isLineNumbers={isLineNumbers} isWhitespace={isWhitespace} />
          ) : tokens ? (
            tokens.map((token, i) =>
              token.className ? (
                <span key={i} className={token.className}>
                  {token.text}
                </span>
              ) : (
                token.text
              ),
            )
          ) : (
            code
          )}
        </code>
      </pre>
      <CodeBlockToolbar code={code} />
    </div>
  )
}
