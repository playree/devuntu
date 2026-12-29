/**
 * 設計書の書式の検査(サーバー専用)
 *
 * 画面ではビューアが本文の上に出す警告を、MCP の結果に載せる形で返す。
 * 検査は同期の処理で、特殊な本文では数秒かかる。本文は利用者が自由に書けるので、サーバー全体を止めないよう
 * ワーカーで動かし、時間とメモリを制限する。DB のロックを持ったまま待たせないよう、トランザクションの外で呼ぶ
 */

import type { DesignDocIssue } from 'markdown-design-doc-viewer-embed/check'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { logger } from '../logger'
import type { MarkdownSection } from './wiki-markdown'
import type { WikiPageBody } from './wiki-page-write'

/** 返す警告の件数の上限。同じ原因の警告が行ごとに並び、結果が長くなりすぎるのを防ぐ */
export const MAX_DESIGN_DOC_WARNINGS = 20

/** 検査の時間の上限(ワーカーの起動を含む)。ふつうの本文なら、最大長でも 0.2 秒ほどで終わる */
const CHECK_TIMEOUT_MS = 2000
const CHECK_MAX_HEAP_MB = 256
/** 同時に検査する数の上限。超えた分は空くまで待たせる(待つのも `CHECK_TIMEOUT_MS` まで) */
const MAX_CONCURRENT_CHECKS = 4

/**
 * ワーカーが読む検査の本体。standalone には next.config.ts の `outputFileTracingIncludes` で含める。
 * `new Worker(new URL(...))` で Turbopack に任せると、Prisma の生成コードがグローバルの `__dirname` を書き換えるため、
 * 組み立てられるワーカーのパスがずれて起動できない
 */
const CHECK_MODULE = path.join(
  /* turbopackIgnore: true */ process.cwd(),
  'node_modules',
  'markdown-design-doc-viewer-embed',
  'check.js',
)

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
import(workerData.module).then(({ checkDesignDoc }) => {
  parentPort.postMessage(checkDesignDoc(workerData.content, { lang: 'en' }))
})
`

/** `line` は 1 始まり */
export type DesignDocWarning = { line: number; message: string }

/**
 * 結果のオブジェクトへそのまま展開する。該当しない項目は持たない。
 * `warningsUnavailable` は検査できなかったとき(警告が無いのと区別する)
 */
export type DesignDocWarnings = {
  warnings?: DesignDocWarning[]
  warningsOmitted?: number
  warningsUnavailable?: true
}

let running = 0
/** 空きを待っている検査。呼ぶと枠を渡す */
const waiting: (() => void)[] = []

const acquireSlot = async () => {
  if (running < MAX_CONCURRENT_CHECKS) {
    running++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const take = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1)
      reject(new Error('timed out waiting for other design doc checks'))
    }, CHECK_TIMEOUT_MS)
    waiting.push(take)
  })
}

/** 待っている検査があれば、`running` を減らさずに枠をそのまま渡す */
const releaseSlot = () => {
  const next = waiting.shift()
  if (next) {
    next()
  } else {
    running--
  }
}

const checkInWorker = async (content: string): Promise<DesignDocIssue[]> => {
  await acquireSlot()
  let worker: Worker | undefined
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<DesignDocIssue[]>((resolve, reject) => {
      worker = new Worker(/* turbopackIgnore: true */ WORKER_SOURCE, {
        eval: true,
        workerData: { module: pathToFileURL(CHECK_MODULE).href, content },
        resourceLimits: { maxOldGenerationSizeMb: CHECK_MAX_HEAP_MB },
      })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', (code) => reject(new Error(`design doc check exited with ${code}`)))
      timer = setTimeout(() => reject(new Error('design doc check timed out')), CHECK_TIMEOUT_MS)
    })
  } finally {
    clearTimeout(timer)
    await worker?.terminate()
    releaseSlot()
  }
}

/**
 * 設計書の警告。通常のページと、警告の無い設計書では空のオブジェクト。
 * 前後の文脈で決まる警告があるので、`section`(`line` は 0 始まりの開始行)を渡しても本文全体を検査し、
 * その節の警告だけを節の先頭から数えた行番号で返す。
 * 検査できなくても(失敗・時間切れ)、ページの読み取りと保存は成功させる
 */
export const designDocWarnings = async (
  { type, content }: WikiPageBody,
  section?: MarkdownSection | null,
): Promise<DesignDocWarnings> => {
  if (type !== 'design_doc') {
    return {}
  }
  const start = section?.line ?? 0
  const end = section ? start + section.content.split(/\r\n?|\n/).length : Infinity
  try {
    const warnings = (await checkInWorker(content))
      .filter(({ severity, line }) => severity === 'warning' && line >= start && line < end)
      .map(({ line, message }) => ({ line: line - start + 1, message }))
    if (warnings.length === 0) {
      return {}
    }
    const omitted = warnings.length - MAX_DESIGN_DOC_WARNINGS
    return {
      warnings: warnings.slice(0, MAX_DESIGN_DOC_WARNINGS),
      ...(omitted > 0 ? { warningsOmitted: omitted } : {}),
    }
  } catch (error) {
    logger.warn({ err: error, length: content.length }, 'design doc check failed')
    return { warningsUnavailable: true }
  }
}
