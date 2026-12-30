/**
 * `prisma.mcpEventSubscription` のメモリ上の代わり
 *
 * 配送は「確保できた行だけを書き換える」条件付きの更新で成り立つので、呼び出しの形ではなく
 * 条件が実際に効いた結果を確かめる。使う演算子だけを実装する
 */

type Row = Record<string, unknown>
type Where = Record<string, unknown>

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value)

const matchField = (value: unknown, condition: unknown): boolean => {
  if (condition === null || typeof condition !== 'object' || condition instanceof Date) {
    return comparable(value) === comparable(condition)
  }
  return Object.entries(condition).every(([op, operand]) => {
    const [a, b] = [comparable(value) as number, comparable(operand) as number]
    switch (op) {
      case 'gt':
        return value != null && a > b
      case 'lte':
        return value != null && a <= b
      case 'not':
        return a !== b
      default:
        throw new Error(`unsupported operator: ${op}`)
    }
  })
}

const matches = (row: Row, where: Where = {}): boolean =>
  Object.entries(where).every(([key, condition]) =>
    key === 'OR' ? (condition as Where[]).some((or) => matches(row, or)) : matchField(row[key], condition),
  )

export const eventSubscriptionStore = () => {
  const rows = new Map<string, Row>()
  const find = (where?: Where) => [...rows.values()].filter((row) => matches(row, where))
  return {
    rows,
    model: {
      findUnique: async ({ where }: { where: Where }) => {
        const [row] = find(where)
        return row ? { ...row, user: { id: row.userId, role: null } } : null
      },
      findFirst: async ({ where }: { where: Where }) => find(where).map((row) => ({ ...row }))[0] ?? null,
      findMany: async ({ where }: { where: Where }) => find(where).map((row) => ({ ...row })),
      count: async ({ where }: { where: Where }) => find(where).length,
      updateMany: async ({ where, data }: { where: Where; data: Row }) => {
        const found = find(where)
        found.forEach((row) => Object.assign(row, data))
        return { count: found.length }
      },
      deleteMany: async ({ where }: { where: Where }) => {
        const found = find(where)
        found.forEach((row) => rows.delete(row.id as string))
        return { count: found.length }
      },
      upsert: async ({ where, create, update }: { where: { id: string }; create: Row; update: Row }) => {
        const row = rows.get(where.id)
        if (row) {
          Object.assign(row, update)
        } else {
          rows.set(where.id, { ...create })
        }
      },
    },
  }
}
