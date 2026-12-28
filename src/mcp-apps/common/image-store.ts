/** 画像の取得の順番と回数の管理(DOM と SDK に依存しない) */

export type ImageTarget = { displayId: string } | { ref: string } | { lanes: readonly unknown[] } | readonly unknown[]

/** 同じページの別の節や、別の引数で開いた同じチケットでも自動取得の上限を共有する */
export const imageTargetOf = (data: ImageTarget): string => {
  if ('ref' in data) {
    return data.ref
  }
  return 'displayId' in data ? data.displayId : ''
}

/**
 * `get_view_image` は利用者ごとに 1 分 60 回までで、同時に開いているほかの画面と共有する。1 つの画面が使い切らないよう、
 * 同時の数と、開いているもの(チケット・ページ)ごとの自動の読み込みを絞る
 */
const CONCURRENCY = 3
const AUTO_LIMIT = 10

type Waiting = { key: string; target?: string; resolve: (url: string) => void; reject: (error: unknown) => void }

export const createImageStore = (fetchImage: (key: string) => Promise<string>) => {
  /** 読み終えたもの・読んでいる途中のもの。失敗したら外し、押したときに読み直せるようにする */
  const images = new Map<string, Promise<string>>()
  /** 読み終えたもの */
  const urls = new Map<string, string>()
  /** 開いているものごとの、自動で読んだ枚数(読めなかったものは除く) */
  const autoCounts = new Map<string, number>()
  /** 失敗したので、自動の読み込みを止めている。回数の制限は利用者ごとなので、開いているものによらない */
  let autoStopped = false
  const queue: Waiting[] = []
  let running = 0

  const countAuto = (target: string, diff: 1 | -1) => autoCounts.set(target, (autoCounts.get(target) ?? 0) + diff)

  /** まだ取りに行っていない自動の読み込みをやめる */
  const dropWaiting = (matches: (target: string) => boolean, error: unknown) => {
    for (const waiting of queue.splice(0)) {
      const { key, target, reject } = waiting
      if (target === undefined || !matches(target)) {
        queue.push(waiting)
        continue
      }
      images.delete(key)
      countAuto(target, -1)
      reject(error)
    }
  }

  /** 失敗したら、制限に達した場合に続けて失敗しないよう、待っている自動の読み込みもやめる */
  const stopAuto = (error: unknown) => {
    autoStopped = true
    dropWaiting(() => true, error)
  }

  const run = () => {
    while (running < CONCURRENCY && queue.length > 0) {
      const { key, target, resolve, reject } = queue.shift() as Waiting
      running++
      fetchImage(key)
        .then(
          (url) => {
            urls.set(key, url)
            resolve(url)
          },
          (error: unknown) => {
            images.delete(key)
            if (target !== undefined) {
              countAuto(target, -1)
            }
            stopAuto(error)
            reject(error)
          },
        )
        .finally(() => {
          running--
          run()
        })
    }
  }

  const load = (key: string, target?: string): Promise<string> => {
    const image = new Promise<string>((resolve, reject) => {
      queue.push({ key, target, resolve, reject })
    })
    images.set(key, image)
    // 誰も待っていない失敗を、未処理の例外にしない
    image.catch(() => {})
    run()
    return image
  }

  return {
    loaded: (key: string): string | undefined => urls.get(key),

    /** 開いているものが変わったとき。もう見えない画像に、取得の回数と同時の数を使わない */
    switchTo(target: string) {
      dropWaiting((waiting) => waiting !== target, new Error('switched'))
    },

    /** 利用者が再読み込みしたとき。失敗で止めた自動の読み込みを、また始められるようにする */
    resumeAuto() {
      autoStopped = false
    },

    /** 利用者が押したときの読み込み。枚数の制限も、失敗で止めたことも関係なく読む */
    load(key: string): Promise<string> {
      // 自動の読み込みとして待っていたら、ほかの画像の失敗でやめないよう、押したものとして扱う
      const waiting = queue.find((item) => item.key === key)
      if (waiting?.target !== undefined) {
        countAuto(waiting.target, -1)
        waiting.target = undefined
      }
      return images.get(key) ?? load(key)
    },

    /** 画面に入ったときの自動の読み込み。読まないとき(枚数の上限・失敗した後)は undefined */
    autoLoad(key: string, target: string): Promise<string> | undefined {
      const image = images.get(key)
      if (image) {
        return image
      }
      if (autoStopped || (autoCounts.get(target) ?? 0) >= AUTO_LIMIT) {
        return undefined
      }
      countAuto(target, 1)
      return load(key, target)
    },
  }
}

export type ImageStore = ReturnType<typeof createImageStore>
