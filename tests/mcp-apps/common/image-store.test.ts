import { createImageStore, imageTargetOf } from '@/mcp-apps/common/image-store'
import { describe, expect, it, vi } from 'vitest'

/** 待っている取得を、テストから 1 件ずつ終わらせる */
const setup = () => {
  const pending = new Map<string, { resolve: (url: string) => void; reject: (error: Error) => void }>()
  const fetchImage = vi.fn(
    (key: string) => new Promise<string>((resolve, reject) => void pending.set(key, { resolve, reject })),
  )
  const finish = async (key: string, error?: Error) => {
    const { resolve, reject } = pending.get(key)!
    if (error) {
      reject(error)
    } else {
      resolve(`url:${key}`)
    }
    await new Promise((r) => setTimeout(r))
  }
  return { store: createImageStore(fetchImage), fetchImage, finish }
}

const keys = (count: number) => Array.from({ length: count }, (_, i) => `k${i}`)
const quiet = (image?: Promise<string>) => image?.catch(() => {})

describe('createImageStore', () => {
  it('同時に読むのは 3 件まで', async () => {
    const { store, fetchImage, finish } = setup()
    keys(5).forEach((key) => store.autoLoad(key, 't'))
    expect(fetchImage.mock.calls.flat()).toEqual(['k0', 'k1', 'k2'])
    await finish('k1')
    expect(fetchImage.mock.calls.flat()).toEqual(['k0', 'k1', 'k2', 'k3'])
  })

  it('自動で読むのは開いているものごとに 10 枚までで、押せばそれを超えて読める', async () => {
    const { store, fetchImage, finish } = setup()
    for (const key of keys(10)) {
      expect(store.autoLoad(key, 't')).toBeDefined()
      await finish(key)
    }
    expect(store.autoLoad('k10', 't')).toBeUndefined()
    expect(fetchImage).toHaveBeenCalledTimes(10)

    void store.load('k10')
    expect(fetchImage).toHaveBeenCalledTimes(11)
    expect(store.autoLoad('other', 't2')).toBeDefined()
  })

  it('同じページの別の節でも自動取得の上限を共有する', async () => {
    const { store, finish, fetchImage } = setup()
    const first = { ref: 'DOC/1', section: '概要' }
    const second = { ref: 'DOC/1', section: '手順' }
    for (const key of keys(10)) {
      store.autoLoad(key, imageTargetOf(first))
      await finish(key)
    }
    store.switchTo(imageTargetOf(second))
    expect(store.autoLoad('next', imageTargetOf(second))).toBeUndefined()
    expect(fetchImage).toHaveBeenCalledTimes(10)
    expect(store.autoLoad('next', imageTargetOf({ ref: 'DOC/2' }))).toBeDefined()
    await finish('next')
  })

  it('チケットは表示 ID で集計する', () => {
    expect(imageTargetOf({ displayId: 'ABC-1' })).toBe('ABC-1')
  })

  it('一覧とかんばんには、対象の ID が無い', () => {
    expect(imageTargetOf([])).toBe('')
    expect(imageTargetOf({ lanes: [] })).toBe('')
  })

  it('同じ画像は、読んでいる途中でも読み終えた後でも取り直さず、枚数にも数えない', async () => {
    const { store, fetchImage, finish } = setup()
    const first = store.autoLoad('a', 't')
    expect(store.autoLoad('a', 't2')).toBe(first)
    await finish('a')
    expect(await store.load('a')).toBe('url:a')
    expect(fetchImage).toHaveBeenCalledTimes(1)
  })

  it('失敗したら自動では再試行せず、待っている自動の読み込みもやめる。押せば読み直せる', async () => {
    const { store, fetchImage, finish } = setup()
    const images = keys(5).map((key) => store.autoLoad(key, 't'))
    const results = Promise.allSettled(images)
    await finish('k0', new Error('rate limited'))
    await finish('k1')
    await finish('k2')

    expect((await results).map(({ status }) => status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
    ])
    expect(fetchImage).toHaveBeenCalledTimes(3)
    expect(store.autoLoad('k0', 't')).toBeUndefined()
    expect(store.autoLoad('new', 't')).toBeUndefined()

    const retried = store.load('k0')
    expect(fetchImage).toHaveBeenCalledTimes(4)
    await finish('k0')
    expect(await retried).toBe('url:k0')
  })

  it('自動の読み込みが失敗しても、利用者が押して待っているものは読む', async () => {
    const { store, fetchImage, finish } = setup()
    keys(3).forEach((key) => quiet(store.autoLoad(key, 't')))
    void store.load('manual')
    await finish('k0', new Error('failed'))
    expect(fetchImage).toHaveBeenLastCalledWith('manual')
  })

  it('再読み込みしたら、失敗で止めた自動の読み込みを再開し、読めなかったものは枚数に数えない', async () => {
    const { store, fetchImage, finish } = setup()
    const images = keys(10).map((key) => quiet(store.autoLoad(key, 't')))
    await finish('k0', new Error('rate limited'))
    await finish('k1')
    await finish('k2')
    await Promise.all(images)
    expect(store.autoLoad('k3', 't')).toBeUndefined()

    store.resumeAuto()
    // 読めたのは 2 枚なので、あと 8 枚
    const resumed = [...keys(12)].filter((key) => !store.loaded(key)).map((key) => store.autoLoad(key, 't'))
    expect(resumed.filter(Boolean)).toHaveLength(8)
    expect(fetchImage.mock.calls.flat().slice(3)).toEqual(['k0', 'k3', 'k4'])
  })

  it('別のものを開いたら、前のものの待っている画像は取りに行かず、戻れば読める', async () => {
    const { store, fetchImage, finish } = setup()
    const before = keys(5).map((key) => quiet(store.autoLoad(key, 'a')))
    store.switchTo('b')
    // 前のものにもあった画像でも、開いたものの分として読む
    void store.autoLoad('k4', 'b')
    for (const key of ['k0', 'k1', 'k2', 'k4']) {
      await finish(key)
    }
    await Promise.all(before)
    expect(fetchImage.mock.calls.flat()).toEqual(['k0', 'k1', 'k2', 'k4'])
    expect(store.loaded('k0')).toBe('url:k0')

    store.switchTo('a')
    expect(store.autoLoad('k3', 'a')).toBeDefined()
    expect(fetchImage).toHaveBeenLastCalledWith('k3')
  })

  it('失敗した後は、まだ開いていなかったものでも、再読み込みするまで自動では読まない', async () => {
    const { store, finish } = setup()
    void quiet(store.autoLoad('a', 't'))
    await finish('a', new Error('rate limited'))
    expect(store.autoLoad('b', 'new')).toBeUndefined()
    store.resumeAuto()
    expect(store.autoLoad('b', 'new')).toBeDefined()
  })

  it('自動の読み込みで待っている画像を押したら、ほかの画像が失敗しても 1 回だけ読み、枚数に数えない', async () => {
    const { store, fetchImage, finish } = setup()
    const auto = keys(4).map((key) => store.autoLoad(key, 't'))
    void quiet(auto[0])
    const pressed = store.load('k3')
    expect(pressed).toBe(auto[3])
    await finish('k0', new Error('failed'))
    await finish('k3')
    expect(await pressed).toBe('url:k3')
    expect(fetchImage.mock.calls.flat()).toEqual(['k0', 'k1', 'k2', 'k3'])

    // 自動で読んだのは k1 と k2 の 2 枚なので、あと 8 枚
    store.resumeAuto()
    const more = Array.from({ length: 10 }, (_, i) => store.autoLoad(`m${i}`, 't'))
    expect(more.filter(Boolean)).toHaveLength(8)
  })
})
