/** 日時。`dayformat` の `tz-minute` と同じ形にする(dayjs は画面を重くするので使わない)。値が無い・読めないときは `-` */
export const formatDateTime = (value: string | null | undefined, timeZone?: string): string => {
  const date = new Date(value ?? NaN)
  if (Number.isNaN(date.getTime())) {
    return '-'
  }
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', { ...options, timeZone })
  } catch {
    // ホストが知らないタイムゾーンを渡してきた
    format = new Intl.DateTimeFormat('en-US', options)
  }
  const part = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]))
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`
}

/** 日付だけの値(UTC 0:00 で保存された期日)。値が無い・読めないときは `-` */
export const formatDate = (value: string | null | undefined): string => {
  const date = new Date(value ?? NaN)
  return Number.isNaN(date.getTime()) ? '-' : date.toISOString().slice(0, 10)
}

/** 期日が、タイムゾーンの今日より前か。当日は期限切れにしない(`isDateOnlyOverdue` と同じ) */
export const isOverdue = (value: string | null | undefined, timeZone?: string): boolean => {
  const due = formatDate(value)
  return due !== '-' && due < formatDateTime(new Date().toISOString(), timeZone).slice(0, 10)
}
