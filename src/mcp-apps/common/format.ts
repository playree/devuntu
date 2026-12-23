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
