import type { Extension, Options } from 'mdast-util-from-markdown'
import { factorySpace } from 'micromark-factory-space'
import { markdownLineEnding } from 'micromark-util-character'

type State = (code: Parameters<typeof markdownLineEnding>[0]) => State | undefined

const opener = '<!--'
const dash = '-'.charCodeAt(0)
const greaterThan = '>'.charCodeAt(0)

// MDXEditor の非公開のコメント構文に揃える。空の <!----> や、本文が > / -> で始まる形は受理しない。
const flowComment = {
  flow: {
    60: {
      concrete: true,
      tokenize(effects, ok, nok) {
        let openerIndex = 0
        let closingDashes = 0

        const readOpener: State = (code) => {
          if (code !== opener.charCodeAt(openerIndex)) {
            return nok(code)
          }
          effects.consume(code)
          openerIndex++
          return openerIndex === opener.length ? firstContent : readOpener
        }

        const firstContent: State = (code) => {
          if (code === greaterThan) {
            return nok(code)
          }
          if (code === dash) {
            effects.enter('data')
            effects.consume(code)
            return afterFirstDash
          }
          return startContent(code)
        }

        const afterFirstDash: State = (code) => (code === greaterThan ? nok(code) : readContent(code))

        const readLineEnding: State = (code) => {
          closingDashes = 0
          effects.enter('lineEnding')
          effects.consume(code)
          effects.exit('lineEnding')
          return factorySpace(effects, startContent, 'linePrefix')
        }

        const startContent: State = (code) => {
          if (markdownLineEnding(code)) {
            return readLineEnding(code)
          }
          effects.enter('data')
          return readContent(code)
        }

        const readContent: State = (code) => {
          if (code === null) {
            return nok(code)
          }
          if (code === greaterThan && closingDashes >= 2) {
            effects.exit('data')
            effects.enter('htmlTextData')
            effects.consume(code)
            effects.exit('htmlTextData')
            effects.exit('htmlText')
            return ok
          }
          if (markdownLineEnding(code)) {
            effects.exit('data')
            return readLineEnding(code)
          }
          closingDashes = code === dash ? closingDashes + 1 : 0
          effects.consume(code)
          return readContent
        }

        return (code) => {
          effects.enter('htmlText')
          return readOpener(code)
        }
      },
    },
  },
} satisfies NonNullable<Options['extensions']>[number]

export const mdxComment = { ...flowComment, text: { 60: { tokenize: flowComment.flow[60].tokenize } } }

export const mdxCommentFromMarkdown: Extension = {
  canContainEols: ['htmlText'],
  enter: {
    htmlText() {
      this.buffer()
    },
  },
  exit: {
    htmlText() {
      this.resume()
    },
  },
}
