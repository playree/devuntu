/** Wiki のページの画面(`get_wiki_page` の結果) */

import { el } from '../common/dom'
import { startView } from '../common/view'

type WikiPage = { ref: string; title: string; url?: string }

const isWikiPage = (json: unknown): json is WikiPage => typeof (json as WikiPage | null)?.ref === 'string'

void startView<WikiPage>({
  title: (_, { text }) => text('wiki'),
  accepts: isWikiPage,
  toolOf: () => 'get_wiki_page',
  urlOf: (data) => data.url,
  render: ({ ref, title }) => el('section', {}, el('div', { class: 'muted' }, ref), el('h1', {}, title)),
})
