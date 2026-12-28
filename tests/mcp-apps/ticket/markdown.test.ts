/** チケットの本文とコメントの Markdown。書かれた HTML やスクリプトは、文字以外のものにならない */

import { parseMarkdown, type MarkdownNode } from '@/mcp-apps/ticket/markdown'
import { describe, expect, it } from 'vitest'

const ORIGIN = 'https://devuntu.example.com'

const parse = (source: string) => parseMarkdown(source, ORIGIN)

const flatten = (nodes: MarkdownNode[]): MarkdownNode[] =>
  nodes.flatMap((node) =>
    typeof node === 'object' && node.type === 'element' ? [node, ...flatten(node.children)] : [node],
  )

/** 木を `p(…)` の形の文字にする */
const show = (nodes: MarkdownNode[]): string =>
  nodes
    .map((node) => {
      if (typeof node === 'string') {
        return node
      }
      switch (node.type) {
        case 'link':
          return `link(${node.label}|${node.url})`
        case 'image':
          return `image(${node.alt}|${node.url})`
        case 'element':
          return `${node.tag}(${show(node.children)})`
      }
    })
    .join('')

const textOf = (nodes: MarkdownNode[]) =>
  flatten(nodes)
    .filter((node) => typeof node === 'string')
    .join('')

describe('描く書式', () => {
  it.each([
    ['見出し', '# a\n\n### b', 'h2(a)h4(b)'],
    ['強調とコード', '**a** *b* `c`', 'p(strong(a) em(b) code(c))'],
    ['リスト', '- a\n  - b\n- c', 'ul(li(p(a)ul(li(p(b))))li(p(c)))'],
    ['引用', '> a', 'blockquote(p(a))'],
    ['コード', '```mermaid\ngraph TD\n```', 'pre(code(graph TD))'],
    ['表', '| a | b |\n|---|---|\n| 1 | **2** |', 'table(tr(th(a)th(b))tr(td(1)td(strong(2))))'],
    ['区切り線と改行', 'a  \nb\n\n---', 'p(abr()b)hr()'],
    ['リンク', '[**a** b](https://example.com/x)', 'p(link(a b|https://example.com/x))'],
    ['相対リンク', '[a](/t/ABC-1)', `p(link(a|${ORIGIN}/t/ABC-1))`],
    ['参照リンク', '[a][x]\n\n[x]: https://example.com/x', 'p(link(a|https://example.com/x))'],
    ['画像', '![a](/api/upload/k.webp)', `p(image(a|${ORIGIN}/api/upload/k.webp))`],
    ['画像のリンク', '[![a](/i.png)](https://example.com/)', `p(image(a|${ORIGIN}/i.png)link(a|https://example.com/))`],
    [
      '文字のまま出すもの',
      '~~a~~ @[a@example.com] ABC-1\n\n- [x] b',
      'p(~~a~~ @[a@example.com] ABC-1)ul(li(p([x] b)))',
    ],
    ['脚注', 'a[^1]です\n\n[^1]: 詳細は別紙。', 'p(a[^1]です)p([^1]: 詳細は別紙。)'],
    [
      '大きさを変えた画像(行の中)',
      'a <img height="10" width="20" alt="b" src="/api/upload/k.webp" /> c',
      `p(a image(b|${ORIGIN}/api/upload/k.webp) c)`,
    ],
    [
      '大きさを変えた画像(行全体)',
      '<img height="10" src="/a.webp" />\n<img src="/b.webp" />',
      `p(image(|${ORIGIN}/a.webp)image(|${ORIGIN}/b.webp))`,
    ],
  ])('%s', (_, source, expected) => {
    expect(show(parse(source))).toBe(expected)
  })

  it('番号付きリストの始まりの番号を保つ', () => {
    expect(parse('3. a')).toMatchObject([{ tag: 'ol', start: 3 }])
  })
})

describe('文に直接書かれた URL', () => {
  const url = 'https://example.com/a_b?c=d&e#f'
  const linked = `link(${url}|${url})`

  it.each([
    ['文の中', `PR: ${url} です`, `p(PR: ${linked} です)`],
    ['日本語に挟まれた URL', `詳細は${url}を参照。`, `p(詳細は${linked}を参照。)`],
    ['文の終わりの記号', `(${url}). ${url}, **${url}**`, `p((${linked}). ${linked}, strong(${linked}))`],
    ['対になった括弧', 'https://example.com/a_(b)', 'p(link(https://example.com/a_(b)|https://example.com/a_(b)))'],
    [
      '対になっていない角括弧',
      `[${url}] [https://a.example]`,
      `p([${linked}] [link(https://a.example|https://a.example/)])`,
    ],
    ['ポートだけのホスト', 'http://localhost:3000', 'p(link(http://localhost:3000|http://localhost:3000/))'],
    ['表のセル', `| a |\n|---|\n| ${url} |`, `table(tr(th(a))tr(td(${linked})))`],
    ['文字に URL を書いたリンク', `[${url} の例](https://example.com/x)`, `p(link(${url} の例|https://example.com/x))`],
    ['コード', `\`${url}\``, `p(code(${url}))`],
    [
      'http 以外',
      'javascript:alert(1) ftp://a.example xhttps://a.example',
      'p(javascript:alert(1) ftp://a.example xhttps://a.example)',
    ],
    ['続けて並べた URL', `${url},${url}`, `p(${linked},${linked})`],
    ['改行の前', `${url}  \na ${url}<br>b`, `p(${linked}br()a ${linked}<br>b)`],
    ['強調として読まれて途中で切れた URL', 'https://a.example/__init__.py', 'p(https://a.example/strong(init).py)'],
    ['タグ風の文字の手前で切れた URL', 'https://a.example/<id>/x', 'p(https://a.example/<id>/x)'],
    ['日本語の手前で切れた URL', 'https://a.example/wiki/日本 ?q=', 'p(https://a.example/wiki/日本 ?q=)'],
    ['日本語の句読点の手前', 'https://a.example/x/。', 'p(link(https://a.example/x/|https://a.example/x/)。)'],
    ['URL にならないもの', 'https:// と https://[a', 'p(https:// と https://[a)'],
  ])('%s', (_, source, expected) => {
    expect(show(parse(source))).toBe(expected)
  })

  it('長い本文でも、時間が長さの 2 乗で伸びない', () => {
    const start = performance.now()
    for (const source of [
      `https://a${')'.repeat(100_000)}`,
      `https://a${'.'.repeat(100_000)}`,
      'https://'.repeat(12_000),
    ]) {
      parse(source)
    }
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('HTML とスクリプト', () => {
  it.each([
    ['ブロックの script', '<script>alert(1)</script>'],
    ['行の中の img', 'a <img src=x onerror=alert(1)> b'],
    ['iframe', '<iframe src="javascript:alert(1)"></iframe>'],
    ['svg', '<svg onload=alert(1)>'],
    ['a', 'a <a href="javascript:alert(1)">b</a>'],
    ['style', '<style>body{display:none}</style>'],
    ['コメント', '<!-- a -->'],
    ['読めない場所の img', '<img src="javascript:alert(1)">'],
    ['属性の値に紛れた src', '<img alt=" src=x " onerror="alert(1)">'],
    ['ほかの要素の混ざった img', '<div><img src="/a.webp"></div>'],
  ])('%s は書かれた文字のまま出す', (_, source) => {
    for (const markdown of [source, `> ${source}`, `- ${source}`]) {
      const nodes = parse(markdown)
      expect(textOf(nodes)).toBe(source)
      const tags = flatten(nodes).flatMap((node) =>
        typeof node === 'string' ? [] : node.type === 'element' ? node.tag : node.type,
      )
      expect(tags.every((tag) => ['p', 'blockquote', 'ul', 'li'].includes(tag))).toBe(true)
    }
  })

  it('表の中の HTML も文字のまま出す', () => {
    expect(show(parse('| <b onclick=alert(1)>a</b> |\n|---|'))).toBe('table(tr(th(<b onclick=alert(1)>a</b>)))')
  })

  it.each([
    '[a](javascript:alert(1))',
    '[a](JaVaScRiPt:alert(1))',
    '[a](&#106;avascript:alert(1))',
    '[a](java&Tab;script:alert(1))',
    '[a](<\x01javascript:alert(1)>)',
    '[a](data:text/html,<script>alert(1)</script>)',
    '[a](vbscript:x)',
    '[a](file:///etc/passwd)',
    '[a][x]\n\n[x]: javascript:alert(1)',
    '<javascript:alert(1)>',
    '![a](javascript:alert(1))',
    '![a](data:image/svg+xml,<svg/onload=alert(1)>)',
    '![a][x]\n\n[x]: javascript:alert(1)',
    '[![a](javascript:alert(1))](javascript:alert(1))',
  ])('%j は、リンクにも画像にもならない', (source) => {
    const nodes = flatten(parse(source))
    expect(nodes.filter((node) => typeof node !== 'string' && node.type !== 'element')).toEqual([])
    expect(textOf(nodes)).toContain('a')
  })
})

describe('極端な本文', () => {
  it.each([
    ['引用', '>'.repeat(5000) + ' a'],
    ['リスト', '- '.repeat(1000) + 'a'],
    ['強調', '*a '.repeat(1000) + 'b' + '*'.repeat(1000)],
    ['角括弧', '['.repeat(2000) + 'a'],
  ])('%s の深い入れ子でも落ちず、文字が残る', (_, source) => {
    expect(textOf(parse(source))).toContain('a')
  })

  it.each([
    [
      'ログのコードブロック',
      '```\n' + '[2026-12-01 10:00:00] [info] user_id=1 job_name=x\n'.repeat(700) + '```',
      'pre',
    ],
    [
      'リストの中のコードブロック',
      '- a\n\n  ```\n' + '  [2026-12-01 10:00:00] [info] user_id=1\n'.repeat(700) + '  ```',
      'ul',
    ],
    ['リンクと強調の多い表', '| a | b |\n|---|---|\n' + '| [x](/x) | **b_c** |\n'.repeat(700), 'table'],
  ])('記号が多くても、%s は書式を付けて出す', (_, source, tag) => {
    const nodes = parse(`# 見出し\n\n${source}\n\n**a**`)
    expect(nodes.map((node) => typeof node !== 'string' && node.type === 'element' && node.tag)).toEqual([
      'h2',
      tag,
      'p',
    ])
  })

  it('コードブロックに見えても文として解析される所の記号は、制限から外さない', () => {
    for (const source of [
      '- a\n  ```\n' + '*a '.repeat(3000),
      '<div>\n```\n\n' + '*a '.repeat(3000),
      '```a`\n' + '*a '.repeat(3000),
    ]) {
      expect(parse(source)).toEqual([{ type: 'element', tag: 'p', children: [source] }])
    }
  })

  it('深すぎるところは、書かれた文字のまま出す', () => {
    const nodes = parse('>'.repeat(100) + ' **a**')
    expect(flatten(nodes).filter((node) => typeof node !== 'string' && node.type === 'element')).toHaveLength(41)
    expect(textOf(nodes)).toMatch(/^>+ \*\*a\*\*$/)
  })

  it('img の src と alt のほかの属性は捨てる', () => {
    expect(parse('<img src="/a.webp" onerror="alert(1)" style="position:fixed">')).toEqual([
      { type: 'element', tag: 'p', children: [{ type: 'image', url: `${ORIGIN}/a.webp`, alt: '' }] },
    ])
  })

  it.each([
    ['リスト', '- '.repeat(20000)],
    ['引用', '> '.repeat(20000)],
    ['番号付きリスト', '1. '.repeat(13000)],
    ['強調', '*a '.repeat(13000)],
    ['角括弧', '[a '.repeat(13000)],
    ['上限に近い入れ子の行', ('> '.repeat(95) + 'a\n').repeat(200)],
    ['上限に近い強調', ('*a '.repeat(490) + 'b*'.repeat(490) + '\n\n').repeat(16)],
    ['続けて書いた強調の記号', '*'.repeat(19500) + 'a' + '*'.repeat(19500)],
    ['続けて書いた角括弧', '['.repeat(19500) + 'a' + ']'.repeat(19500)],
    ['下線形式の見出し', 'a\n=\n'.repeat(9700)],
    ['閉じない処理命令', 'a ' + '<?'.repeat(19_900)],
    ['閉じないコメント', 'a ' + '<!--'.repeat(9_900)],
    ['閉じない宣言', 'a ' + '<!a'.repeat(13_000)],
    ['上限に近い、閉じないコメント', 'a ' + '<!--'.repeat(95) + 'b'.repeat(39_000)],
    ['空白と img', '<img ' + ' '.repeat(39000)],
    ['長い属性名の img', '<img ' + 'a'.repeat(39000) + '>'],
  ])('上限(4 万文字)いっぱいの %s でも、固まらない', (_, source) => {
    // 固まればテストの制限時間(5 秒)で失敗する
    expect(parse(source).length).toBeGreaterThan(0)
  })

  it('値の無い属性や引用符の無い属性があっても、img の src と alt を読む', () => {
    expect(show(parse(`<img hidden width=10 data-src="/x.webp" src = '/a.webp' alt="b">`))).toBe(
      `p(image(b|${ORIGIN}/a.webp))`,
    )
    expect(show(parse('<img src src="/a.webp">'))).toBe(`p(image(|${ORIGIN}/a.webp))`)
  })

  it('読めない場所の img が、読める img に混ざっていても消えない', () => {
    const ok = '<img src="/ok.png">'
    const ng = '<img src="javascript:alert(1)" alt="note">'
    expect(show(parse(`${ok}\n${ng}`))).toBe(`p(${ok}\n${ng})`)
    expect(show(parse(`${ok} ${ng}`))).toBe(`p(image(|${ORIGIN}/ok.png) ${ng})`)
  })

  it('空の本文は何も出さない', () => {
    expect(parse('')).toEqual([])
  })
})
