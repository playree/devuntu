import { CodePart, CodeToken, splitCodeLines, splitCodeSpaces } from '@/lib/markdown-code'
import { FC, Fragment, useMemo } from 'react'

const PART_CLASSES: Record<CodePart['kind'], string | undefined> = {
  text: undefined,
  space: 'code-space',
  wideSpace: 'code-wide-space',
  tab: 'code-tab',
}

const Spaces: FC<{ text: string }> = ({ text }) =>
  splitCodeSpaces(text).map(({ kind, text }, i) =>
    kind === 'text' ? (
      text
    ) : (
      <span key={i} className={PART_CLASSES[kind]}>
        {text}
      </span>
    ),
  )

/**
 * 行番号・空白の記号を付けたコード。
 * 番号と記号は CSS の `::before`(globals.css の `.code-*`)で出し、範囲選択でコピーした文字列に混ざらないようにする
 */
export const CodeLines: FC<{ tokens: CodeToken[]; isLineNumbers: boolean; isWhitespace: boolean }> = ({
  tokens,
  isLineNumbers,
  isWhitespace,
}) => {
  const lines = useMemo(() => splitCodeLines(tokens), [tokens])

  return lines.map((line, i) => {
    const isLast = i === lines.length - 1
    return (
      <Fragment key={i}>
        {isLineNumbers && <span className='code-line-number' data-line={i + 1} />}
        {line.map(({ text, className }, j) => {
          const content = isWhitespace ? <Spaces text={text} /> : text
          return className ? (
            <span key={j} className={className}>
              {content}
            </span>
          ) : (
            <Fragment key={j}>{content}</Fragment>
          )
        })}
        {isWhitespace && !isLast && <span className='code-break' />}
        {!isLast && '\n'}
      </Fragment>
    )
  })
}
