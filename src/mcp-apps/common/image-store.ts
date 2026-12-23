/** 画像の取得の順番と回数の管理(DOM と SDK に依存しない) */

/**
 * `get_image` は利用者ごとに 1 分 30 回までで、AI からの呼び出しと共有する。画面が使い切らないよう、
 * 同時の数と、開いているもの(チケット・ページ)ごとの自動の読み込みを絞る
 */
const CONCURRENCY = 3
const AUTO_LIMIT = 10

type Waiting = { key: string; target?: string; resolve: (url: string) => void; reject: (error: unknown) => void }

export const createImageStore = (fetchImage: (key: string) => Promise<string>) => {
  /** 読み終えたもの・読んでいる途中のもの。失敗したら外し、押したときに読み直せるようにする */
  const images = new Map<string, Promise<string>>()
  /** 開いているものごとの、自動で読んだ枚数と、失敗して止めたか */
  const autos = new Map<string, { count: number; stopped: boolean }>()
  const queue: Waiting[] = []
  let running = 0

  const autoOf = (target: string) => {
    const auto = autos.get(target) ?? { count: 0, stopped: false }
    autos.set(target, auto)
    return auto
  }

  /** 失敗したら、制限に達した場合に続けて失敗しないよう、待っている自動の読み込みもやめる */
  const stopAuto = (error: unknown) => {
    for (const auto of autos.values()) {
      auto.stopped = true
    }
    for (const waiting of queue.splice(0)) {
      if (waiting.target === undefined) {
        queue.push(waiting)
      } else {
        waiting.reject(error)
      }
    }
  }

  const run = () => {
    while (running < CONCURRENCY && queue.length > 0) {
      const { key, resolve, reject } = queue.shift() as Waiting
      running++
      fetchImage(key)
        .then(resolve, (error: unknown) => {
          stopAuto(error)
          reject(error)
        })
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
    image.catch(() => images.delete(key))
    run()
    return image
  }

  return {
    /** 利用者が押したときの読み込み。枚数の制限も、失敗で止めたことも関係なく読む */
    load: (key: string): Promise<string> => images.get(key) ?? load(key),

    /** 画面に入ったときの自動の読み込み。読まないとき(枚数の上限・失敗した後)は undefined */
    autoLoad(key: string, target: string): Promise<string> | undefined {
      const image = images.get(key)
      if (image) {
        return image
      }
      const auto = autoOf(target)
      if (auto.stopped || auto.count >= AUTO_LIMIT) {
        return undefined
      }
      auto.count++
      return load(key, target)
    },
  }
}

export type ImageStore = ReturnType<typeof createImageStore>
