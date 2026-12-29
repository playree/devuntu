/** ツールの結果の読み取り(DOM と SDK に依存しない) */

export type ToolContent = { type: string; text?: string; data?: string; mimeType?: string }
export type ToolResult = { content?: ToolContent[]; isError?: boolean }

const textsOf = (result: ToolResult): string[] =>
  (result.content ?? []).flatMap(({ type, text }) => (type === 'text' && text !== undefined ? [text] : []))

/**
 * 結果のテキストのうち、画面が描ける JSON として読める最も長いものを返す。
 *
 * 結果が長いと、AI 向けに縮めたテキストを先頭に足すホスト(VS Code)がある。縮めたものも JSON として読めることがあるので、
 * 最初に読めたものは使わない
 */
export const readResult = <T>(result: ToolResult, accepts: (json: unknown) => json is T): T | undefined => {
  for (const text of textsOf(result).sort((a, b) => b.length - a.length)) {
    try {
      const json: unknown = JSON.parse(text)
      if (accepts(json)) {
        return json
      }
    } catch {
      // JSON でないテキスト(ホストが足した案内など)
    }
  }
  return undefined
}

export const errorTextOf = (result: ToolResult): string => textsOf(result).join('\n').trim()

/** 画像を `data:` URL にする。画像が無ければ undefined */
export const imageDataUrl = (result: ToolResult): string | undefined => {
  const image = result.content?.find(({ type }) => type === 'image')
  return image?.data && /^image\/[\w.+-]+$/.test(image.mimeType ?? '')
    ? `data:${image.mimeType};base64,${image.data}`
    : undefined
}
