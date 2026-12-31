'use client'

import { fitMermaidFontFamily } from '@/lib/markdown-mermaid'
import { useResolvedTheme } from '@/lib/use-resolved-theme'
import { useLocale } from '@/locale/client'
import { Skeleton } from '@heroui/react'
import { FC, useEffect, useId, useState } from 'react'
import { ReadOnlyCodeBlock } from './readonly-code-block'

type Rendered = { code: string; isDark: boolean } & ({ svg: string } | { error: string })

/** mermaid は設定(initialize)がグローバルなので、テーマの違う描画が混ざらないよう1つずつ描く */
let renderQueue: Promise<unknown> = Promise.resolve()

const queueRender = <T,>(render: () => Promise<T>): Promise<T> => {
  const result = renderQueue.then(render)
  renderQueue = result.catch(() => undefined)
  return result
}

const renderDiagram = (id: string, code: string, isDark: boolean): Promise<string> =>
  queueRender(async () => {
    const { default: mermaid } = await import('mermaid')
    mermaid.initialize({
      startOnLoad: false,
      // リンクを http / https / mailto と相対パスに限り、クリックイベントなどのスクリプトを無効にする
      securityLevel: 'strict',
      theme: isDark ? 'dark' : 'default',
      fontFamily: fitMermaidFontFamily(getComputedStyle(document.body).fontFamily) || undefined,
      // 色を CSS 変数と相対色ではなく値で書き出し、HTML 出力したファイルを古いブラウザで開いても色が付くようにする
      output: { cssVariables: false },
    })
    return (await mermaid.render(id, code)).svg
  })

/**
 * mermaid のフェンスドコードを図として描画する。
 *
 * mermaid 本体は大きいので、このブロックがあるときだけ読み込む。
 * 描画が終わるまでは印刷用ページが待てるよう目印付きの枠を出す(useWhenRendered)。
 * 書き間違いなどで描画できないときは、エラーと元のコードを出す。
 */
export const MermaidDiagram: FC<{ code: string }> = ({ code }) => {
  const { t } = useLocale()
  const isDark = useResolvedTheme() === 'dark'
  // useId の `:` / `«` は mermaid が要素の id とセレクタに使うため取り除く
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [rendered, setRendered] = useState<Rendered>()

  useEffect(() => {
    let cancelled = false
    renderDiagram(id, code, isDark)
      .then(
        (svg): Rendered => ({ code, isDark, svg }),
        (e: unknown): Rendered => ({ code, isDark, error: e instanceof Error ? e.message : String(e) }),
      )
      .then((result) => {
        if (!cancelled) {
          setRendered(result)
        }
      })
    return () => {
      cancelled = true
    }
  }, [id, code, isDark])

  const current = rendered?.code === code && rendered.isDark === isDark ? rendered : undefined
  if (!current) {
    return <Skeleton data-markdown-loading className='my-2 h-32 w-full rounded-lg' />
  }
  if ('error' in current) {
    return (
      <div className='my-2'>
        <p className='text-danger text-sm'>{t('msg_mermaid_render_failed')}</p>
        <p className='text-muted mb-1 font-mono text-xs wrap-break-word whitespace-pre-wrap'>{current.error}</p>
        <ReadOnlyCodeBlock code={code} />
      </div>
    )
  }
  return (
    <div
      /**
       * mermaid はラベルを HTML ではなく SVG のテキストで描き、許可した要素・属性だけで SVG を組み立てる。
       * 本文の `%%{init}%%` やフロントマターからは securityLevel を変えられない(mermaid の secure 設定)
       */
      className='markdown-mermaid'
      dangerouslySetInnerHTML={{ __html: current.svg }}
    />
  )
}
