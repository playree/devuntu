'use client'

import { codeMirrorDark } from '@/components/code/codemirror-dark'
import { notify } from '@/components/notify'
import { repairMarkdownForMdx } from '@/lib/markdown-mdx-repair'
import { PUBLIC_ATTACHMENT_OWNER, type AttachmentOwner } from '@/lib/storage/attachment-owner'
import { uploadFile, uploadImage } from '@/lib/storage/upload'
import { useResolvedTheme } from '@/lib/use-resolved-theme'
import { useLocale } from '@/locale/client'
import { cn } from '@heroui/react'
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  ChangeCodeMirrorLanguage,
  codeBlockPlugin,
  codeMirrorPlugin,
  CodeToggle,
  ConditionalContents,
  CreateLink,
  diffSourcePlugin,
  DiffSourceToggleWrapper,
  headingsPlugin,
  imagePlugin,
  InsertCodeBlock,
  InsertImage,
  InsertTable,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  markdownShortcutPlugin,
  MDXEditor,
  quotePlugin,
  Separator,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  UndoRedo,
} from '@mdxeditor/editor'
import '@mdxeditor/editor/style.css'
import { FC, ReactElement, useEffect, useMemo, useRef, useState } from 'react'
import { alertToMarkdownPlugin } from './mdx-alert-plugin'
import { decoratorClickPlugin } from './mdx-decorator-click-plugin'
import { FileUploadProvider, InsertFile } from './mdx-file-dialog'
import { footnotePlugin } from './mdx-footnote-plugin'
import { MdxImageDialog } from './mdx-image-dialog'
import { MdxEditImageToolbar, MdxImagePlaceholder } from './mdx-image-toolbar'
import { MdxLinkDialog } from './mdx-link-dialog'
import { MentionCandidatesProvider, mentionPlugin } from './mdx-mention-plugin'
import { referencePlugin } from './mdx-reference-plugin'
import { sanitizeHtmlPlugin } from './mdx-sanitize-plugin'
import { MentionCandidate } from './mention-menu'
import { MentionUsersProvider } from './mention-node'

/** コードブロックの言語選択に出す一覧(キーは Markdown のフェンス言語名) */
const CODE_BLOCK_LANGUAGES = {
  '': 'Text',
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  json: 'JSON',
  sql: 'SQL',
  bash: 'Bash',
  css: 'CSS',
  html: 'HTML',
  md: 'Markdown',
  // 編集面では色付けしないテキストとして扱い、表示面で図にする
  mermaid: 'Mermaid',
}

/** rich-text と source のみ(diff は差分の元テキストを持たないため出さない) */
const VIEW_MODES = ['rich-text', 'source'] as const

/** シリアライズ時の記法を固定して、保存のたびに差分が出るのを防ぐ */
const TO_MARKDOWN_OPTIONS = { bullet: '-', listItemIndent: 'one' } as const

/** コードブロック非選択時に出す通常のリッチテキスト用コントロール */
const RichTextControls: FC<{ allowImages: boolean }> = ({ allowImages }) => (
  <>
    <UndoRedo />
    <Separator />
    <BoldItalicUnderlineToggles />
    <CodeToggle />
    <Separator />
    <BlockTypeSelect />
    <ListsToggle />
    <Separator />
    <CreateLink />
    {allowImages && <InsertImage />}
    {allowImages && <InsertFile />}
    <InsertTable />
    <InsertCodeBlock />
  </>
)

/**
 * ツールバー。コードブロックにフォーカスがある間は CodeMirror で効かない
 * リッチテキスト用コントロールを隠し、言語セレクタだけを出す。
 * ビュー切替は常に使えるよう DiffSourceToggleWrapper は分岐の外に置く。
 */
const Toolbar: FC<{ allowImages: boolean }> = ({ allowImages }) => (
  <DiffSourceToggleWrapper options={[...VIEW_MODES]}>
    <ConditionalContents
      options={[
        { when: (editor) => editor?.editorType === 'codeblock', contents: () => <ChangeCodeMirrorLanguage /> },
        { fallback: () => <RichTextControls allowImages={allowImages} /> },
      ]}
    />
  </DiffSourceToggleWrapper>
)

export type MdxEditorCoreProps = {
  /** 初期 Markdown。MDXEditor の仕様上、マウント後の変更は反映されない */
  markdown: string
  onChange: (markdown: string) => void
  onBlur?: () => void
  /** ポップアップの描画先。HeroUI Modal 内では Modal.Dialog を渡す */
  overlayContainer?: HTMLElement | null
  /**
   * 挿入した画像・ファイルの持ち主(ボード / Wiki スペース)。配信時の可視判定に使われる。
   * 省略すると全ログインユーザーが参照できる添付(public)になるので、ボード・スペースに属する本文では必ず渡すこと
   */
  uploadOwner?: AttachmentOwner
  /**
   * true で画像とファイルを挿入できるようにする(既定 false)。false の間はツールバーの画像・ファイルのボタンを出さず、
   * 貼り付け / ドロップでもアップロードしない。既存の画像記法の表示は残る。マウント時の値で固定される。
   * true にする本文は、保存先を添付の掃除の参照元(`src/lib/storage/attachment-ref.ts`)に加えること
   */
  allowImages?: boolean
  /**
   * `@` 入力時に出すメンション候補。空 / 未指定なら候補は出ない。
   * ボードに属する本文では、そのボードのメンバー(担当者候補と同じ集合)を渡す
   */
  mentionCandidates?: MentionCandidate[]
  placeholder?: string
  autoFocus?: boolean
  className?: string
}

/**
 * MDXEditor 本体。テーマが確定した後にだけマウントする。
 *
 * MDXEditor は `plugins` 配列が差し替わると内部の Lexical エディタを組み直すため、
 * 配列の参照はマウント後ずっと変えてはいけない(編集中の内容が失われる)。
 * `isDark` は初回の値で固定し、以降のテーマ切替では CodeMirror の拡張を変えない。
 * リッチテキスト面は className の `dark-theme` が追従するので見た目は破綻しない。
 */
const MdxEditorInner: FC<MdxEditorCoreProps & { isDark: boolean }> = ({
  markdown,
  onChange,
  onBlur,
  overlayContainer,
  uploadOwner = PUBLIC_ATTACHMENT_OWNER,
  allowImages = false,
  mentionCandidates,
  placeholder,
  autoFocus,
  className,
  isDark,
}) => {
  // マウント時のテーマで固定する(編集中にテーマを切り替えても plugins を作り直さない)
  const [isDarkAtMount] = useState(isDark)
  const [allowImagesAtMount] = useState(allowImages)
  /**
   * `<host>` のような MDX として読めない `<` が 1 つでもあると本文全体がリッチテキストで開けないため、先に直す。
   * onChange は編集したときにしか呼ばれないので、開いただけでは呼び元の値(元の本文)は変わらない
   */
  const [initialMarkdown] = useState(() => repairMarkdownForMdx(markdown))

  /**
   * 添付の持ち主は編集中に変わりうる(新規チケットモーダルのボード選択)。
   * plugins を作り直すと編集中の内容が失われるため、ハンドラの参照は固定したまま
   * ref 越しに最新値を読む。
   */
  const ownerRef = useRef(uploadOwner)
  useEffect(() => {
    ownerRef.current = uploadOwner
  }, [uploadOwner])

  /**
   * 失敗通知の文言。`t` はロケール切替で参照が変わるため、ハンドラの参照を固定したまま
   * 最新のものを読めるよう ref 越しにする。
   */
  const { t } = useLocale()
  const failedTitleRef = useRef(t('msg_image_upload_failed'))
  useEffect(() => {
    failedTitleRef.current = t('msg_image_upload_failed')
  }, [t])

  // useState の遅延初期化で初回マウント時の関数を固定する(ref を render 中に読まないため)
  const [uploadHandler] = useState(() => async (file: File) => {
    try {
      return await uploadImage(file, ownerRef.current)
    } catch (e) {
      /**
       * imagePlugin はツールバー / 貼り付け / ドラッグ&ドロップ / 差し替えのどの経路でも
       * アップロードの失敗を Promise の中で投げ直すだけで UI に出さない。ここで拾って通知する。
       * resolve に変えると src の無い壊れた画像ノードが挿入されるため、投げ直しは残す。
       */
      notify.error(failedTitleRef.current, { description: e instanceof Error ? e.message : undefined })
      throw e
    }
  })

  // ファイルの失敗通知はダイアログ側(mdx-file-dialog.tsx)が出す
  const [fileUploadHandler] = useState(() => (file: File) => uploadFile(file, ownerRef.current))

  const plugins = useMemo(() => {
    // source モードとコードブロックの CodeMirror は basicLight がハードコードされているため、
    // ダーク時は basicDark(選択色の補正込み)を渡して上書きする。カスタム拡張は拡張配列の先頭=高優先度で入り、
    // CodeMirror は高優先度の StyleModule を最後にマウントするので後勝ちで有効になる。
    const codeMirrorExtensions = isDarkAtMount ? codeMirrorDark : []
    return [
      // 危険な生HTMLはここで落とすため、編集して保存すると本文からも消える
      sanitizeHtmlPlugin(),
      decoratorClickPlugin(),
      headingsPlugin(),
      quotePlugin(),
      // 注意書き(`> [!NOTE]`)は引用のまま編集させ、書き出しで目印が崩れないようにする
      alertToMarkdownPlugin(),
      listsPlugin(),
      linkPlugin(),
      // 型は要素を必ず返す関数を要求するが、閉じている間は null を返す実装で問題ない
      linkDialogPlugin({ LinkDialog: MdxLinkDialog as () => ReactElement }),
      thematicBreakPlugin(),
      tablePlugin(),
      /**
       * imageUploadHandler を渡すと、ツールバーの InsertImage に加えて
       * 貼り付け / ドラッグ&ドロップも imagePlugin 側が拾ってアップロードするようになる。
       * ハンドラは ref に固定した安定参照なので plugins は作り直されない。
       * 画像を禁止する場合もプラグイン自体は残す(既存本文の画像記法を読み込めなくなるため)。
       * ハンドラが無いと、画像だけの貼り付けは握りつぶされ、ドロップは何もしない。
       * UI 一式は既定の CSS Modules 実装からアプリの部品に差し替える
       */
      imagePlugin({
        imageUploadHandler: allowImagesAtMount ? uploadHandler : null,
        ImageDialog: MdxImageDialog,
        /**
         * imagePlugin の引数の型は props を取らないコンポーネントしか受け付けないが、
         * 実際には ImageEditor が対象ノードの情報を props として渡して描画する
         */
        EditImageToolbar: MdxEditImageToolbar as FC,
        imagePlaceholder: MdxImagePlaceholder,
      }),
      // 候補は React context 経由で渡すため、引数に候補を取らず参照が固定される(mdx-mention-plugin.tsx)
      mentionPlugin({ typeahead: true }),
      // ツールバーには出さないが、既存本文の参照リンク・脚注を取り込めるようにする
      referencePlugin(),
      footnotePlugin(),
      codeBlockPlugin({ defaultCodeBlockLanguage: '' }),
      codeMirrorPlugin({ codeBlockLanguages: CODE_BLOCK_LANGUAGES, codeMirrorExtensions }),
      markdownShortcutPlugin(),
      diffSourcePlugin({ viewMode: 'rich-text', codeMirrorExtensions }),
      toolbarPlugin({ toolbarContents: () => <Toolbar allowImages={allowImagesAtMount} /> }),
    ]
    // uploadHandler / allowImagesAtMount は useState で固定した値なので、依存に入れても plugins は作り直されない
  }, [isDarkAtMount, allowImagesAtMount, uploadHandler])

  return (
    <MentionCandidatesProvider candidates={mentionCandidates}>
      <MentionUsersProvider users={mentionCandidates}>
        <FileUploadProvider handler={fileUploadHandler}>
          <MDXEditor
            markdown={initialMarkdown}
            // 初期値の正規化による変更は無視する(編集していないのに dirty になるのを防ぐ)
            onChange={(value, initialMarkdownNormalize) => {
              if (!initialMarkdownNormalize) {
                onChange(value)
              }
            }}
            onBlur={onBlur ? () => onBlur() : undefined}
            overlayContainer={overlayContainer}
            placeholder={placeholder}
            autoFocus={autoFocus}
            // dark-theme が MDXEditor 公式のダーク切替。className の各語は
            // ポップアップ用コンテナにもコピーされるため、ドロップダウンとダイアログにも効く
            className={cn(isDark && 'dark-theme', className)}
            // globals.css の .markdown を編集面にも効かせて表示側と見た目を揃える。
            // globals.css の `.mdxeditor .markdown` は最小行数(--mdx-min-rows)の適用先も兼ねる
            contentEditableClassName='markdown'
            toMarkdownOptions={TO_MARKDOWN_OPTIONS}
            plugins={plugins}
          />
        </FileUploadProvider>
      </MentionUsersProvider>
    </MentionCandidatesProvider>
  )
}

/**
 * MDXEditor の実体。ブラウザ専用なので `next/dynamic` の `ssr: false` 経由で読み込む前提。
 *
 * プラグインを親ファイルで静的 import すると SSR バンドルへ入ってしまうため、
 * MDXEditor 関連の import はすべてこのファイルに閉じ込めて default export する。
 * ツールバーに出さない構文(`---` / `![](url)`)のプラグインも、既存本文を
 * パースエラーにしないために読み込んでおく。
 *
 * テーマ(useResolvedTheme)は初回レンダーでは undefined なので、確定するまで
 * 本体をマウントしない。先にマウントすると確定直後に plugins が作り直されてしまう。
 */
const MdxEditorCore: FC<MdxEditorCoreProps> = (props) => {
  const resolvedTheme = useResolvedTheme()
  if (!resolvedTheme) {
    return null
  }
  return <MdxEditorInner {...props} isDark={resolvedTheme === 'dark'} />
}

export default MdxEditorCore
