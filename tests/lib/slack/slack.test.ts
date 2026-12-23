/**
 * Slack 通知の純粋関数の単体テスト
 *
 * `src/lib/slack-server.ts`(fetch) と `src/lib/slack-account.ts`(prisma) は
 * DB / ネットワークに依存するためテスト対象にしない。判断部分は `src/lib/slack.ts` の
 * 純粋関数へ寄せてあるので、そちらを検証する(`google-calendar-server.ts` と同じ方針)。
 */

import { announcementText } from '@/lib/notify/notify'
import {
  buildLinkMessage,
  buildTicketUnfurlBlocks,
  classifySlackError,
  escapeSlackText,
  linkifySlackText,
  SLACK_CHANNEL_ID_PATTERN,
} from '@/lib/slack/slack'
import { describe, expect, it } from 'vitest'

describe('SLACK_CHANNEL_ID_PATTERN: 保存できるのはチャンネルIDだけ', () => {
  it.each(['C0123ABCD', 'GABCDEFGH', 'C0123ABCDEFGH'])('チャンネルIDを受け付ける(%s)', (id) => {
    expect(SLACK_CHANNEL_ID_PATTERN.test(id)).toBe(true)
  })

  it.each([
    ['#general', 'チャンネル名は chat.postMessage の宛先にできるが、改名で壊れるので受けない'],
    ['U0123ABCD', 'ユーザーIDを保存すると DM が飛んでしまう'],
    ['C012', '短すぎる'],
    ['c0123ABCD', '小文字始まり'],
    ['', '未設定は null として扱うので空文字はここへ来ない'],
  ])('チャンネルID以外は弾く(%s)', (id, reason) => {
    expect(SLACK_CHANNEL_ID_PATTERN.test(id), reason).toBe(false)
  })
})

describe('escapeSlackText: 利用者入力を mrkdwn の特殊記法として解釈させない', () => {
  it('& を最初に置換するので二重エスケープにならない', () => {
    // `<` を先に置換すると、生まれた `&lt;` の `&` をさらに変換して `&amp;lt;` になってしまう
    expect(escapeSlackText('<a & b>'), '& が先に処理されている').toBe('&lt;a &amp; b&gt;')
  })

  it('全体メンションを無害化する', () => {
    expect(escapeSlackText('<!channel>'), 'チケット名から全体メンションを飛ばせてはいけない').toBe('&lt;!channel&gt;')
  })

  it('ユーザーメンションを無害化する', () => {
    expect(escapeSlackText('<@U123ABC>')).toBe('&lt;@U123ABC&gt;')
  })

  it('mrkdwn の装飾記号と日本語はそのまま残す', () => {
    // Slack がエスケープを要求するのは & < > の 3 文字だけ
    expect(escapeSlackText('*太字* _斜体_ `code`')).toBe('*太字* _斜体_ `code`')
  })

  it('空文字は空文字', () => {
    expect(escapeSlackText('')).toBe('')
  })
})

describe('classifySlackError: error コードを後処理の分類へ落とす', () => {
  const cases: { error: string | undefined; expected: string; label: string }[] = [
    { error: 'channel_not_found', expected: 'unlinked', label: '宛先が見つからない' },
    { error: 'not_in_channel', expected: 'unlinked', label: 'Bot がチャンネルに参加していない' },
    { error: 'user_not_found', expected: 'unlinked', label: '宛先ユーザーが居ない' },
    { error: 'token_revoked', expected: 'revoked', label: 'トークンが失効' },
    { error: 'invalid_auth', expected: 'revoked', label: 'トークンが不正' },
    { error: 'account_inactive', expected: 'revoked', label: 'アプリが無効化' },
    { error: 'ratelimited', expected: 'rate_limited', label: 'レート制限' },
    { error: 'service_unavailable', expected: 'retryable', label: 'Slack 側の一時障害' },
    { error: 'request_timeout', expected: 'retryable', label: 'タイムアウト' },
    { error: 'invalid_blocks', expected: 'failed', label: '想定外のリクエスト' },
  ]

  for (const { error, expected, label } of cases) {
    it(`${label}(${error}) は ${expected}`, () => {
      expect(classifySlackError(error)).toBe(expected)
    })
  }

  it('未知のコードは failed に寄せて送信を止めない', () => {
    expect(classifySlackError('some_new_error_code'), '新しいコードが増えても壊れない').toBe('failed')
  })

  it('error が無い場合も failed', () => {
    expect(classifySlackError(undefined)).toBe('failed')
  })
})

describe('linkifySlackText: URL を明示リンクにする', () => {
  it.each([
    ['https://example.com/a', '<https://example.com/a>'],
    ['手順 (https://example.com/a)', '手順 (<https://example.com/a>)'],
    ['https://example.com/aを参照', '<https://example.com/a>を参照'],
    ['http://example.com/A_(b)。次', '<http://example.com/A_(b)>。次'],
    ['https://example.com/a. https://example.com/b', '<https://example.com/a>. <https://example.com/b>'],
    ['https://example.com/を参照', '<https://example.com/>を参照'],
    ['https://example.com/a(参照)', '<https://example.com/a>(参照)'],
    ['https://example.com/a[注]', '<https://example.com/a>[注]'],
    ['https://example.com/a,https://example.com/b', '<https://example.com/a>,<https://example.com/b>'],
    ['[https://example.com/a](https://example.com/a)', '[<https://example.com/a>](<https://example.com/a>)'],
    ['https://example.com/?a=1&amp;b=2', '<https://example.com/?a=1&amp;amp;b=2>'],
    ['https://example.com/?a=1&b=2 & <b>', '<https://example.com/?a=1&amp;b=2> &amp; &lt;b&gt;'],
  ])('%s', (text, expected) => {
    expect(linkifySlackText(text)).toBe(expected)
  })

  it.each([
    ['[手順](https://example.com/A_\\(b\\))PDF版', '手順 (<https://example.com/A_(b)>)PDF版'],
    ['<https://example.com/a>はこちら', '<https://example.com/a> はこちら'],
    ['[手順](https://example.com/a)PDF版', '手順 (<https://example.com/a>)PDF版'],
    ['[A](https://example.com/a)<https://example.com/b>', 'A (<https://example.com/a>)<https://example.com/b>'],
    ['[A](https://example.com/a)[B](https://example.com/b)', 'A (<https://example.com/a>)B (<https://example.com/b>)'],
  ])('Markdown リンクの後ろをリンク先に含めない: %s', (source, expected) => {
    expect(linkifySlackText(announcementText(source))).toBe(expected)
  })

  it('コードの中の URL は変換しない', () => {
    expect(linkifySlackText('`https://example.com/a` と https://example.com/b')).toBe(
      '`https://example.com/a` と <https://example.com/b>',
    )
    expect(linkifySlackText('```curl `https://example.com/a`\nhttps://example.com/b```')).toBe(
      '```curl `https://example.com/a`\nhttps://example.com/b```',
    )
  })

  it('抜粋の上限で途中まで切れた URL と、ホスト名の無い書きかけは変換しない', () => {
    expect(linkifySlackText('参照: https://example.com/ab…')).toBe('参照: https://example.com/ab…')
    expect(linkifySlackText('https://... と https://')).toBe('https://... と https://')
  })

  it.each([
    'https://example.com/wiki/日本語',
    'https://example.com/wiki/お知らせ',
    'https://example.com/search?q=Slack通知',
    'https://example.com/?q=検索',
    'https://example.com/?q=a|b',
    'https://example.日本/a',
  ])('続きを拾えず別のページになる URL は変換しない: %s', (text) => {
    expect(linkifySlackText(text)).toBe(text)
  })

  it('特殊記法は組み立てさせない', () => {
    expect(linkifySlackText('<https://example.com/a|偽のラベル> <!channel> @here')).toBe(
      '&lt;https://example.com/a|偽のラベル&gt; &lt;!channel&gt; @here',
    )
  })
})

describe('buildLinkMessage: chat.postMessage のペイロードを組み立てる', () => {
  const base = {
    subject: '[PRJ-12] ログイン画面のレイアウト崩れ',
    url: 'https://devuntu.example.com/t/PRJ-12',
    body: '田中太郎さんがコメントであなたをメンションしました',
    openLabel: 'チケットを開く',
  }

  it('text(フォールバック)が空にならない', () => {
    // blocks だけだと通知バナー / プッシュ通知の本文が空になる
    const res = buildLinkMessage(base)
    expect(res.text.length, '通知プレビューに使われるので必須').toBeGreaterThan(0)
    expect(res.text).toContain('[PRJ-12]')
  })

  it('section にチケットURLのリンクが入る', () => {
    const res = buildLinkMessage(base)
    expect(JSON.stringify(res.blocks)).toContain(`<${base.url}|`)
  })

  it('末尾にチケットを開くリンクを置く', () => {
    const res = buildLinkMessage(base)
    expect(res.blocks.at(-1)).toEqual({
      type: 'section',
      text: { type: 'mrkdwn', verbatim: true, text: `*<${base.url}|🔗 チケットを開く>*` },
    })
  })

  it('ボタンを使わない(押すと Slack がアプリの応答を求め、注意が出る)', () => {
    const blocks = JSON.stringify(buildLinkMessage({ ...base, markdown: '本文' }).blocks)
    expect(blocks).not.toContain('"actions"')
    expect(blocks).not.toContain('"button"')
  })

  it('本文の差し替えで文言が切り替わる(コメント経由かどうかは呼び出し側が決める)', () => {
    const res = buildLinkMessage({ ...base, body: '田中太郎さんがあなたをメンションしました' })
    expect(res.text).toContain('田中太郎さんがあなたをメンションしました')
  })

  it('件名の利用者入力がエスケープされる', () => {
    const res = buildLinkMessage({ ...base, subject: '[PRJ-1] <!channel> を直す' })
    const blocks = JSON.stringify(res.blocks)
    expect(blocks, 'blocks 側は必ずエスケープを通す').toContain('&lt;!channel&gt;')
    expect(blocks, '生の全体メンションが残ってはいけない').not.toContain('<!channel>')
    // text は通知プレビューに使われるため、blocks と同じくエスケープ済みでなければならない
    expect(res.text, 'フォールバックの text にも生の全体メンションを残さない').not.toContain('<!channel>')
  })

  it('3000字を超える件名は切り詰める(invalid_blocks で落ちないようにする)', () => {
    const res = buildLinkMessage({ ...base, subject: 'あ'.repeat(5000) })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText.length, 'Block Kit の section は 3000 字が上限').toBeLessThanOrEqual(3000)
    expect(res.text.length).toBeLessThanOrEqual(3000)
    // 件名だけで上限に達しても、リンク記法は閉じたままにする
    expect(sectionText.startsWith(`*<${base.url}|`), '開きが残る').toBe(true)
    expect(sectionText).toContain('>*')
  })

  it('本文が長くてもリンク記法は壊さない', () => {
    const res = buildLinkMessage({ ...base, body: 'い'.repeat(5000) })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText.length).toBeLessThanOrEqual(3000)
    // 切り詰めの対象は本文側。見出しのリンクは丸ごと残る
    expect(sectionText.startsWith(`*<${base.url}|${base.subject}>*\n`)).toBe(true)
  })

  it('抜粋が引用として本文の下に入る', () => {
    const res = buildLinkMessage({ ...base, excerpt: 'iOS Safari だけで再現しました' })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText, 'mrkdwn の引用にして本文と区別する').toContain('\n>iOS Safari だけで再現しました')
    // 抜粋を届けるのが目的なので、プッシュ通知の時点で内容が見えるようにする
    expect(res.text).toContain('iOS Safari だけで再現しました')
  })

  it('複数行の抜粋(アナウンスの本文)は行ごとに引用にする', () => {
    const res = buildLinkMessage({ ...base, excerpt: 'v1.0.0\n\n• 機能A' })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    // mrkdwn の引用は行頭の `>` でしか続かない。空行も引用の中に残す
    expect(sectionText.endsWith('\n>v1.0.0\n>\n>• 機能A')).toBe(true)
  })

  it('長い複数行の抜粋は、収まらない行を途中で切らずに落として `>…` で続きを示す', () => {
    const line = 'あ'.repeat(900)
    const res = buildLinkMessage({ ...base, excerpt: [line, line, line, line].join('\n') })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText.length).toBeLessThanOrEqual(3000)
    expect(sectionText.endsWith(`\n>${line}\n>${line}\n>${line}\n>…`)).toBe(true)
    expect(res.text.length).toBeLessThanOrEqual(3000)
  })

  it('エスケープで伸びた抜粋も上限に収め、1 行目を切り詰めるときは文字参照を壊さない', () => {
    const res = buildLinkMessage({ ...base, excerpt: '&'.repeat(1000) })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText.length).toBeLessThanOrEqual(3000)
    expect(sectionText).toMatch(/(&amp;)+…$/)
  })

  it('通知バナーの抜粋を切り詰める位置にある絵文字は分割しない', () => {
    const heading = `${base.subject}\n${base.body}\n>`
    const prefix = 'あ'.repeat(3000 - heading.length - 2)
    const res = buildLinkMessage({ ...base, excerpt: `${prefix}🚀 続き` })
    expect(res.text).toBe(`${heading}${prefix}…`)
  })

  it('本文と抜粋の URL は section でだけリンクにし、通知バナーには記法を出さない', () => {
    const res = buildLinkMessage({
      ...base,
      body: '公開しました\nhttps://example.com/a',
      excerpt: '• 手順 (https://example.com/b)',
    })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText).toContain('\n<https://example.com/a>\n>• 手順 (<https://example.com/b>)')
    expect(res.text).toContain('\nhttps://example.com/a\n>• 手順 (https://example.com/b)')
  })

  it('上限の境界がどこに来ても、リンクと文字参照の記法を途中で切らない', () => {
    const urls = Array.from({ length: 200 }, (_, i) => `https://example.com/?a=${i}&b=1`).join(' ')
    for (let pad = 0; pad < 45; pad++) {
      const long = `${'あ'.repeat(pad)} ${urls}`
      for (const param of [{ body: long }, { excerpt: long }, { excerpt: long.replaceAll(' ', '\n') }]) {
        const res = buildLinkMessage({ ...base, ...param })
        const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
        expect(sectionText.length).toBeLessThanOrEqual(3000)
        // 完全なリンクと行頭の引用を除くと、`<` や途中の文字参照が残らない
        const rest = sectionText.replace(/<https:[^<>]*>/g, '')
        expect(rest).not.toContain('<')
        expect(rest).not.toMatch(/&(?!amp;)/)
        expect(sectionText.length, 'リンク 1 つ分より多くは落とさない').toBeGreaterThan(2950)
      }
    }
  })

  it('抜粋が無い場合は引用行を作らない', () => {
    const res = buildLinkMessage(base)
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText).toBe(`*<${base.url}|${base.subject}>*\n${base.body}`)
  })

  it('抜粋の利用者入力がエスケープされる', () => {
    const res = buildLinkMessage({ ...base, excerpt: '<!channel> 見てください' })
    expect(JSON.stringify(res.blocks)).not.toContain('<!channel>')
    expect(res.text, 'フォールバックの text にも生の全体メンションを残さない').not.toContain('<!channel>')
  })

  it('本文で予算を使い切ったら抜粋を落とす(壊れた記法より欠落を選ぶ)', () => {
    const res = buildLinkMessage({ ...base, body: 'い'.repeat(5000), excerpt: 'う'.repeat(500) })
    const sectionText = (res.blocks[0] as { text: { text: string } }).text.text
    expect(sectionText.length).toBeLessThanOrEqual(3000)
    expect(sectionText.startsWith(`*<${base.url}|${base.subject}>*\n`)).toBe(true)
    expect(sectionText, '入り切らない抜粋は行ごと落とす').not.toContain('\n>')
  })

  it('markdown があれば 見出しの section と末尾のリンクの間に markdown ブロックを置き、section には引用を付けない', () => {
    const markdown = '| a | b |\n| - | - |\n| 1 | 2 |'
    const res = buildLinkMessage({ ...base, excerpt: '本文の抜粋', markdown })
    expect(res.blocks.map((block) => block.type)).toEqual(['section', 'markdown', 'section'])
    expect(res.blocks[1]).toEqual({ type: 'markdown', text: markdown })
    expect((res.blocks[0] as { text: { text: string } }).text.text).not.toContain('\n>')
    expect(res.text, '通知バナーには抜粋を引用で出す').toContain('>本文の抜粋')
  })

  it('markdown が無ければ markdown ブロックを置かない', () => {
    expect(buildLinkMessage(base).blocks.map((block) => block.type)).toEqual(['section', 'section'])
  })
})

describe('buildLinkMessage: 投稿の先頭のメンション', () => {
  const base = {
    subject: '[NEWS/3] 年末年始の休業',
    url: 'https://devuntu.example.com/wiki/NEWS/3',
    body: 'テストユーザーさんがアナウンスを公開しました',
    openLabel: 'ページを開く',
  }
  const sectionText = (res: ReturnType<typeof buildLinkMessage>) =>
    (res.blocks[0] as { text: { text: string } }).text.text

  it.each(['here', 'channel'] as const)('%s を通知バナーと最初の section の先頭に付ける', (mention) => {
    const res = buildLinkMessage({ ...base, mention })
    expect(res.text.startsWith(`<!${mention}> ${base.subject}\n`)).toBe(true)
    expect(sectionText(res).startsWith(`<!${mention}> *<${base.url}|${base.subject}>*\n`)).toBe(true)
  })

  it('markdown ブロックで送るときも section の先頭に付ける', () => {
    const res = buildLinkMessage({ ...base, markdown: '本文', mention: 'channel' })
    expect(sectionText(res).startsWith('<!channel> *<')).toBe(true)
    expect(res.blocks[1]).toEqual({ type: 'markdown', text: '本文' })
  })

  it('指定しなければ付けない', () => {
    const res = buildLinkMessage(base)
    expect(res.text).not.toContain('<!')
    expect(sectionText(res)).not.toContain('<!')
  })

  it.each([undefined, 'here'] as const)('自由入力のメンションを自動変換させない(選択: %s)', (mention) => {
    const res = buildLinkMessage({
      ...base,
      subject: '@channel のお知らせ',
      body: '@here <!channel>',
      excerpt: '@everyone を含む本文',
      mention,
    })
    expect(res.blocks[0]).toMatchObject({ text: { type: 'mrkdwn', verbatim: true } })
    expect(sectionText(res)).toContain('@channel のお知らせ')
    expect(sectionText(res)).toContain('@here &lt;!channel&gt;')
    expect(sectionText(res)).toContain('>@everyone を含む本文')
    expect(sectionText(res).match(/<![^>]+>/g) ?? []).toEqual(mention ? [`<!${mention}>`] : [])
    expect(res).not.toHaveProperty('link_names')
  })

  it('件名・文面に書いたメンションの記法はエスケープしたまま(付けたものだけが効く)', () => {
    const res = buildLinkMessage({ ...base, body: '<!channel> 至急', mention: 'here' })
    expect(res.text).toContain('&lt;!channel&gt; 至急')
    expect(sectionText(res)).toContain('&lt;!channel&gt; 至急')
    expect(sectionText(res).match(/<!/g), '付けたメンションだけ').toHaveLength(1)
  })

  it('件名が上限まで長くても section は上限に収まり、メンションとリンクの記法は壊れない', () => {
    const res = buildLinkMessage({ ...base, subject: 'あ'.repeat(5000), mention: 'channel' })
    const text = sectionText(res)
    expect(text.length).toBeLessThanOrEqual(3000)
    expect(text.startsWith(`<!channel> *<${base.url}|`)).toBe(true)
    expect(text.endsWith('>*')).toBe(true)
    expect(res.text.startsWith('<!channel> ')).toBe(true)
    expect(res.text.length).toBeLessThanOrEqual(3000)
  })
})

describe('buildTicketUnfurlBlocks: chat.unfurl のプレビューを組み立てる', () => {
  const base = {
    url: 'https://devuntu.example.com/t/PRJ-12',
    displayId: 'PRJ-12',
    title: 'ログイン画面のレイアウト崩れ',
    fields: [
      { label: 'ステータス', value: '対応中' },
      { label: '優先度', value: '高' },
      { label: '担当者', value: '田中太郎' },
      { label: '期限', value: '2026-08-31' },
    ],
  }

  /** section の fields を取り出す(fields が無ければ空配列) */
  const fieldsOf = (blocks: unknown[]) =>
    (blocks[1] as { fields?: { text: string }[] } | undefined)?.fields?.map(({ text }) => text) ?? []

  it('見出しにチケットURLのリンクと表示IDが入る', () => {
    const blocks = buildTicketUnfurlBlocks(base)
    const heading = (blocks[0] as { text: { text: string } }).text.text
    expect(heading).toBe('*<https://devuntu.example.com/t/PRJ-12|[PRJ-12] ログイン画面のレイアウト崩れ>*')
  })

  it('渡した項目が section の fields に並ぶ', () => {
    expect(fieldsOf(buildTicketUnfurlBlocks(base))).toEqual([
      '*ステータス*\n対応中',
      '*優先度*\n高',
      '*担当者*\n田中太郎',
      '*期限*\n2026-08-31',
    ])
  })

  it('値が空の項目は落とす(未設定の担当者・期限で空欄を出さない)', () => {
    const blocks = buildTicketUnfurlBlocks({
      ...base,
      fields: [
        { label: 'ステータス', value: '対応予定' },
        { label: '担当者', value: '' },
        { label: '期限', value: '' },
      ],
    })
    expect(fieldsOf(blocks)).toEqual(['*ステータス*\n対応予定'])
  })

  it('項目が 1 つも無ければ fields の section 自体を作らない', () => {
    // 空の fields を持つ section は invalid_blocks になる
    const blocks = buildTicketUnfurlBlocks({ ...base, fields: [] })
    expect(blocks).toHaveLength(1)
  })

  it('チケット名の利用者入力がエスケープされる', () => {
    const blocks = buildTicketUnfurlBlocks({ ...base, title: '<!channel> を直す' })
    const json = JSON.stringify(blocks)
    expect(json).toContain('&lt;!channel&gt;')
    expect(json, 'チャンネル全員に見えるので生の全体メンションを残さない').not.toContain('<!channel>')
  })

  it('担当者名の利用者入力もエスケープされる', () => {
    const blocks = buildTicketUnfurlBlocks({
      ...base,
      fields: [{ label: '担当者', value: '<@U123ABC>' }],
    })
    expect(fieldsOf(blocks)).toEqual(['*担当者*\n&lt;@U123ABC&gt;'])
  })

  it('3000字を超える見出しは切り詰め、リンク記法は壊さない', () => {
    const blocks = buildTicketUnfurlBlocks({ ...base, title: 'あ'.repeat(5000) })
    const heading = (blocks[0] as { text: { text: string } }).text.text
    expect(heading.length).toBeLessThanOrEqual(3000)
    // 組み立ててから切ると閉じの `>*` が落ちてリンクが崩れる
    expect(heading.startsWith(`*<${base.url}|`), '開きが残る').toBe(true)
    expect(heading.endsWith('>*'), '閉じが残る').toBe(true)
  })

  it('10 件を超える項目は切り捨てる(fields の上限)', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ label: `l${i}`, value: `v${i}` }))
    expect(fieldsOf(buildTicketUnfurlBlocks({ ...base, fields: many }))).toHaveLength(10)
  })
})
