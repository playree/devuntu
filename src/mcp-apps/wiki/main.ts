/** Wiki のページの画面(`get_wiki_page` の結果) */

import { startView } from '../common/view'
import { isWikiPage, type WikiPage } from './data'
import { createPage } from './page'
import './style.css'

void startView<WikiPage>({
  title: (_, { text }) => text('wiki'),
  accepts: isWikiPage,
  toolOf: () => 'get_wiki_page',
  urlOf: (data) => data.url,
  viewing: ({ ref }) => ({ kind: 'wiki_page', ref }),
  render: createPage,
})
