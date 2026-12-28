/** 設計書の書式の検査(件数の上限・節への絞り込み・行番号・検査に失敗したとき) */

import { logger } from '@/lib/logger'
import { designDocWarnings, MAX_DESIGN_DOC_WARNINGS } from '@/lib/wiki/wiki-design-doc-check'
import { extractMarkdownSection } from '@/lib/wiki/wiki-markdown'
import { checkDesignDoc } from 'markdown-design-doc-viewer-embed/check'
import { Worker } from 'node:worker_threads'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }))
vi.mock('node:worker_threads', { spy: true })

const FRONT_MATTER = '---\ntype: design_doc\ntitle: x\n---\n'
const BROKEN_LINE = '│ a   │'
const box = (rows = 1) => ['```', '┌────┐', ...Array<string>(rows).fill(BROKEN_LINE), '└────┘', '```', ''].join('\n')
const doc = (body: string) => ({ type: 'design_doc' as const, content: FRONT_MATTER + body })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('designDocWarnings', () => {
  it('警告を 1 始まりの行番号と英語の文言で返す', async () => {
    const page = doc(`## 図\n${box()}`)
    const { warnings, ...rest } = await designDocWarnings(page)

    expect(warnings).toEqual([{ line: 8, message: expect.stringContaining('right border') }])
    expect(page.content.split('\n')[7]).toBe(BROKEN_LINE)
    expect(rest).toEqual({})
  })

  it('警告が無ければ項目を持たない。紐付け漏れなどの info は含めない', async () => {
    const page = doc('```mermaid\n%% @link-headings\nsequenceDiagram\nA->>B: x\nB->>C: y\n```\n\n## x\n')

    expect(checkDesignDoc(page.content).map(({ severity }) => severity)).toEqual(['info'])
    expect(await designDocWarnings(page)).toEqual({})
  })

  it('通常のページは検査しない', async () => {
    expect(await designDocWarnings({ ...doc(box()), type: 'page' })).toEqual({})
    expect(Worker).not.toHaveBeenCalled()
  })

  it('上限を超えた分は warningsOmitted に件数だけを入れる', async () => {
    expect(await designDocWarnings(doc(box(MAX_DESIGN_DOC_WARNINGS)))).not.toHaveProperty('warningsOmitted')

    const result = await designDocWarnings(doc(box(MAX_DESIGN_DOC_WARNINGS + 3)))
    expect(result.warnings).toHaveLength(MAX_DESIGN_DOC_WARNINGS)
    expect(result.warningsOmitted).toBe(3)
  })

  it('節を渡すと、その節の警告だけを節の先頭からの行番号で返す。上限は節で絞った後に当てる', async () => {
    const page = doc(`## 前\n${box(MAX_DESIGN_DOC_WARNINGS + 1)}## 図\n${box()}## 後\n${box()}`)
    const section = extractMarkdownSection(page.content, '図')

    expect(await designDocWarnings(page, section)).toEqual({ warnings: [{ line: 4, message: expect.any(String) }] })
    expect(section?.content.split('\n')[3]).toBe(BROKEN_LINE)
  })

  it.each([2, 4])('節の前に単独の CR が %i 個あっても警告の行がずれたり節から外れたりしない', async (count) => {
    const page = doc(`前書き${'\r'.repeat(count)}本文\n## 図\n${box()}`)
    const section = extractMarkdownSection(page.content, '図')
    expect(await designDocWarnings(page, section)).toEqual({ warnings: [{ line: 4, message: expect.any(String) }] })
  })

  it('節の中の CRLF・CR・LF をそれぞれ1行と数える', async () => {
    const page = doc(`## 図\r\n前書き\n${box().replaceAll('\n', '\r')}## 次\n${box()}`)
    const section = extractMarkdownSection(page.content, '図')
    expect(section).not.toBeNull()
    expect(await designDocWarnings(page, section)).toEqual({ warnings: [{ line: 5, message: expect.any(String) }] })
  })

  it('ワーカーを起動できなければ、ログに残して warningsUnavailable を返す', async () => {
    vi.mocked(Worker).mockImplementationOnce(function () {
      throw new Error('broken')
    } as never)

    expect(await designDocWarnings(doc(box()))).toEqual({ warningsUnavailable: true })
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('時間のかかる本文は途中で打ち切り、その間もほかの処理を止めない', async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 50)
    const startedAt = performance.now()
    // 閉じないタグが続くと、検査の時間が長さの 2 乗で伸びる(最大長で 3 秒ほど)。遅い本文を重ねて確実に超えさせる
    const slow = `<!-- detail -->\n\n<div>\n${'<script "'.repeat(60_000)}`
    const result = await designDocWarnings(doc(slow))
    clearInterval(timer)

    expect(result).toEqual({ warningsUnavailable: true })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(performance.now() - startedAt).toBeLessThan(4000)
    expect(ticks).toBeGreaterThan(10)
  })

  it('同時に検査する数の上限を超えた分は、空くのを待って検査する', async () => {
    const page = doc(box())
    const results = await Promise.all(Array.from({ length: 10 }, () => designDocWarnings(page)))

    expect(results.map(({ warnings }) => warnings?.length)).toEqual(Array(10).fill(1))
  })

  it('枠が時間内に空かなければ、待つのをやめる。空けば次を検査できる', async () => {
    const slow = doc(`<!-- detail -->\n\n<div>\n${'<script "'.repeat(60_000)}`)
    const blocked = Array.from({ length: 4 }, () => designDocWarnings(slow))
    const last = designDocWarnings(doc(box()))

    expect(await last).toEqual({ warningsUnavailable: true })
    await Promise.all(blocked)
    expect(await designDocWarnings(doc(box()))).toHaveProperty('warnings')
  })
})
