/**
 * 画面の文言。画面は HTML 1 つで完結させるので、Devuntu のロケールファイル(`src/locale`)とは別に小さく持つ
 */

const ja = {
  ticket: 'チケット',
  tickets: '検索結果',
  wiki: 'Wiki',
  reload: '再読み込み',
  open: 'Devuntu で開く',
  loading: '読み込み中…',
  cancelled: 'キャンセルされました',
  unreadable: '結果が大きすぎるなどの理由で表示できません',
  narrow_search: '条件を絞ると表示できることがあります',
  init_failed: 'このクライアントでは表示できません',
  tool_error: 'エラーが返されました',
  rejected: '取得できませんでした。このクライアントでは使えない操作か、一時的な障害の可能性があります',
  failed: '取得できませんでした',
  retry: 'もう一度試す',
  load_image: '画像を読み込む',
  image: '画像',
}

const en: Record<keyof typeof ja, string> = {
  ticket: 'Ticket',
  tickets: 'Search results',
  wiki: 'Wiki',
  reload: 'Reload',
  open: 'Open in Devuntu',
  loading: 'Loading…',
  cancelled: 'Cancelled',
  unreadable: 'This result cannot be displayed. It may be too large',
  narrow_search: 'Narrowing the search may help',
  init_failed: 'This client cannot display this view',
  tool_error: 'The tool returned an error',
  rejected: 'Could not load. This client may not support this action, or there may be a temporary problem',
  failed: 'Could not load',
  retry: 'Try again',
  load_image: 'Load image',
  image: 'Image',
}

export type TextKey = keyof typeof ja
export type Lang = 'ja' | 'en'

export const langOf = (locale: string | undefined): Lang => (/^ja\b/i.test(locale ?? '') ? 'ja' : 'en')

export const textOf = (lang: Lang, key: TextKey): string => (lang === 'ja' ? ja : en)[key]
