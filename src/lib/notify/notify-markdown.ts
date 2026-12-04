/**
 * アナウンスの本文を Slack の markdown ブロックへ載せる形にする
 *
 * markdown ブロックは標準の Markdown(テーブル・見出し・リスト・コード・引用・区切り線)を Slack 側で
 * header / rich_text / table / divider などのブロックへ変換して描画する。変換後のブロックにも
 * 1 メッセージの上限(ブロック数・テーブルの文字数)が掛かるので、超えない範囲で切る。
 */

import { textPrefix } from '../text-util'
import {
  decodeCharacterReferences,
  keptToken,
  RE_AUTOLINK,
  RE_BACKSLASH_ESCAPE,
  RE_BARE_URL,
  RE_CODE_BLOCK,
  RE_CODE_SPAN,
  RE_IMAGE,
  RE_KEPT_TOKEN,
  replaceMentions,
  splitBareUrl,
  stripHtmlTags,
} from './notify'

/**
 * 変換で別のブロックになる要素(見出し・テーブル・区切り線)の上限。
 * 1 つごとに前後の rich_text と合わせて最大 2 ブロック増えるので、見出し・ボタンと合わせて 50 ブロックに収まる数にする
 */
export const MARKDOWN_SPLIT_MAX = 20

/** 1 メッセージのテーブルのセルの文字数の合計の上限(Slack は 10,000)。区切りの `|` も数えるので余裕を持つ */
export const MARKDOWN_TABLE_CHARS_MAX = 9000

/** 1 つのテーブルの行の上限(Slack は 100)。区切りの行も数える */
export const MARKDOWN_TABLE_ROWS_MAX = 100

/** 続きがあることを示す行 */
const MORE = '…'

/** 見出し・区切り線の行 */
const RE_HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/
const RE_THEMATIC_BREAK_LINE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
/** テーブルの区切りの行(`| --- | :-: |`) */
const RE_TABLE_DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const isTableDelimiter = (line: string) => line.includes('|') && RE_TABLE_DELIMITER.test(line)

/** コードブロックの開きの囲みの行(`RE_CODE_BLOCK` と同じく、バッククォートの囲みは情報文字列にバッククォートを含めない) */
const RE_FENCE_OPEN = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/
/** コードブロックの閉じの囲みの行(囲みの文字だけ) */
const RE_FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
/** setext 見出しの下線(`===`)。`---` は区切り線として数える */
const RE_SETEXT_UNDERLINE = /^[ \t]{0,3}=+[ \t]*$/

/** Slack が `<!channel>` などの特殊な記法として読む `<` と、それを書くための `&` をエスケープする(`>` は引用の記法なので残す) */
const escapeSlackMarkdown = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** `\<` `\&` は Markdown のエスケープを外す。残すと後段で付けた `&lt;` がエスケープされた `&` として文字のまま出る */
const RE_ESCAPED_SLACK_CHAR = /\\([&<])/g

/** 山括弧で囲まれたリンク先は、空白や丸括弧も URL の一部として拾う */
const RE_MARKDOWN_LINK = /\[([^\]]*)]\([ \t]*(?:<([^<>\n]*)>|([^\s)]*))[^)]*\)/g

/**
 * 本文を記法を残したまま整える。
 *
 * - コード(ブロック・インライン)は中身を変えない(Slack はコードの中の `<...>` を記法として読まず、`&lt;` はそのまま出る。実際の投稿で確認済み)
 * - 画像は代替テキストだけにする(アップロード画像はログインしないと開けない)
 * - リンクは http(s) ならそのまま、相対パスはラベルだけにする(外から開けない)
 * - メンションは `@表示名`、生の HTML タグは落とし、文字参照は実体へ戻してから Slack 向けにエスケープする
 */
const toSlackMarkdown = (content: string, mentionNames: ReadonlyMap<string, string>): string => {
  const kept: string[] = []
  const keep = (text: string) => keptToken(kept.push(text) - 1)
  const restore = (text: string) => text.replace(RE_KEPT_TOKEN, (_matched, index: string) => kept[Number(index)])

  const codeKept = content
    .replace(RE_CODE_BLOCK, (matched, fence: string, code: string) => {
      // 閉じていない囲みも閉じて渡す(閉じないと以降がすべてコードになる)
      const opening = matched.slice(0, matched.indexOf('\n') + 1 || undefined).trim()
      const body = replaceMentions(code.replace(/\r?\n$/, ''), mentionNames)
      return keep(body ? `${opening}\n${body}\n${fence}` : `${opening}\n${fence}`)
    })
    .replace(RE_CODE_SPAN, (matched) => keep(replaceMentions(matched, mentionNames)))

  const linkKept = replaceMentions(codeKept, mentionNames)
    .replace(RE_IMAGE, '$1')
    .replace(RE_MARKDOWN_LINK, (_matched, label: string, angleDestination: string | undefined, destination: string) => {
      const url = restore(angleDestination ?? destination)
      if (!/^https?:\/\//i.test(url)) {
        return label
      }
      const safeLabel = escapeSlackMarkdown(
        decodeCharacterReferences(stripHtmlTags(label).replace(RE_ESCAPED_SLACK_CHAR, '$1')),
      )
      // URL の `<` は Slack の特殊な記法の始まりになりうるので、URL として同じ意味の %3C にする
      const safeUrl = url.replace(/</g, '%3C')
      // 山括弧を外すので、エスケープを一度戻してから空白を符号化し、`\` と丸括弧をエスケープし直す
      // (末尾の `\` がそのまま残ると、後ろに付ける `)` をエスケープしてリンクが閉じなくなる)
      const linkUrl =
        angleDestination === undefined
          ? safeUrl
          : safeUrl
              .replace(RE_BACKSLASH_ESCAPE, '$1')
              .replaceAll(' ', '%20')
              .replaceAll('\t', '%09')
              .replace(/[\\()]/g, '\\$&')
      // リンクを退避する前にラベルのコードを戻す。退避した文字列の中に目印を残さない
      return keep(`[${restore(safeLabel)}](${linkUrl})`)
    })
    // Slack のリンク記法(`<URL|ラベル>`)を書いたものは URL として扱わず、文字のまま出す
    .replace(RE_AUTOLINK, (matched, url: string) => (/^[!-~]+$/.test(url) && !/[|<]/.test(url) ? keep(url) : matched))
    .replace(RE_BARE_URL, (matched) => {
      const { url, rest } = splitBareUrl(matched)
      return keep(url.replace(RE_BACKSLASH_ESCAPE, '$1')) + rest
    })

  const text = escapeSlackMarkdown(
    decodeCharacterReferences(stripHtmlTags(linkKept).replace(RE_ESCAPED_SLACK_CHAR, '$1')),
  )
  return restore(text.replace(/\n{3,}/g, '\n\n')).trim()
}

/**
 * Slack の上限に収まるところまで行を積む。
 *
 * 文字数・別ブロックになる要素の数・テーブルの文字数と行数のどれかを超える行の手前で止め、`…` の行を足す。
 * コードブロックの途中で止めたら囲みを閉じる(閉じないと `…` までコードになる)
 */
const fitSlackMarkdown = (text: string, max: number): string => {
  const lines = text.split('\n')
  const fitted: string[] = []
  let length = 0
  let splits = 0
  let tableChars = 0
  let tableRows = 0
  let fence: string | null = null

  const close = () => {
    const tail = [...(fence ? [fence] : []), '', MORE]
    return [...fitted, ...tail].join('\n')
  }

  for (const [i, line] of lines.entries()) {
    const closing: RegExpExecArray | null = fence ? RE_FENCE_CLOSE.exec(line) : null
    const closes = !!closing && closing[1][0] === fence?.[0] && closing[1].length >= (fence?.length ?? 0)
    const opening: RegExpExecArray | null = fence ? null : RE_FENCE_OPEN.exec(line)
    // この行を積んだ後に開いたままの囲みを閉じる分と、`…` の分を残しておく
    const openFence: string | null = closes ? null : (opening?.[1] ?? fence)
    const reserve = (openFence ? openFence.length + 1 : 0) + MORE.length + 2
    if (length + line.length + 1 + reserve > max) {
      if (fitted.length === 0 && !opening) {
        // 1 行目から収まらなければ、何も出さないより途中までを出す(文字参照の途中では切らない)
        fitted.push(textPrefix(line, max - MORE.length - 2).replace(/&[a-z]*$/, ''))
      }
      return close()
    }

    if (fence) {
      if (closes) {
        fence = null
      }
    } else if (opening) {
      fence = opening[1]
    } else if (line.includes('|') && (tableRows > 0 || isTableDelimiter(lines[i + 1] ?? ''))) {
      if (tableRows === 0) {
        splits++
      }
      tableRows++
      tableChars += line.length
      if (splits > MARKDOWN_SPLIT_MAX || tableRows > MARKDOWN_TABLE_ROWS_MAX || tableChars > MARKDOWN_TABLE_CHARS_MAX) {
        return close()
      }
    } else {
      tableRows = 0
      const setext = RE_SETEXT_UNDERLINE.test(line) && !!fitted.at(-1)?.trim()
      if (RE_HEADING.test(line) || RE_THEMATIC_BREAK_LINE.test(line) || setext) {
        splits++
        if (splits > MARKDOWN_SPLIT_MAX) {
          return close()
        }
      }
    }

    fitted.push(line)
    length += line.length + 1
  }

  return fitted.join('\n')
}

/**
 * アナウンスの本文を Slack の markdown ブロックへ載せる形にする。上限を超える分は行単位で切り、`…` の行を足す
 */
export const announcementMarkdown = (
  content: string,
  max: number,
  /** メンションの表示名。キーは `findMentions()` が返す正規化済みのメールアドレス */
  mentionNames: ReadonlyMap<string, string> = new Map(),
): string => fitSlackMarkdown(toSlackMarkdown(content.replace(/\r\n?/g, '\n'), mentionNames), max)
