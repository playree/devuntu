'use client'

import { useLocale } from '@/locale/client'
import { ToggleButton, Tooltip } from '@heroui/react'
import { FC, ReactNode } from 'react'
import { CopyButton } from '../general/copy-button'
import { NumberedListIcon, PilcrowIcon } from '../icon'
import { notify } from '../notify'
import { useCodeView } from './code-view-context'

/** タッチ操作の端末では押しやすい大きさにする */
const BUTTON_CLASS = 'size-6 min-w-0 rounded-sm p-0 [@media(hover:none)]:size-8'

const CodeViewToggle: FC<{
  label: string
  icon: ReactNode
  isSelected: boolean
  onChange: (isSelected: boolean) => void
}> = ({ label, icon, isSelected, onChange }) => (
  <Tooltip delay={300}>
    <ToggleButton
      isIconOnly
      size='sm'
      variant='ghost'
      aria-label={label}
      isSelected={isSelected}
      onChange={onChange}
      className={BUTTON_CLASS}
    >
      {icon}
    </ToggleButton>
    <Tooltip.Content showArrow>{label}</Tooltip.Content>
  </Tooltip>
)

/**
 * コードブロックの右上に重ねるボタン(行番号・空白と改行の記号・コピー)。親に `group/code relative` が要る。
 * ホバーできる端末では、マウスを乗せたとき・キーボードで移ったとき・コピーした直後だけ見せる
 */
export const CodeBlockToolbar: FC<{ code: string }> = ({ code }) => {
  const { t } = useLocale()
  const { isLineNumbers, isWhitespace, setLineNumbers, setWhitespace } = useCodeView()

  return (
    <div
      data-export-exclude
      className='border-border bg-background absolute top-1.5 right-1.5 flex gap-0.5 rounded-md border p-0.5 opacity-0 transition-opacity group-hover/code:opacity-100 has-focus-visible:opacity-100 has-data-copied:opacity-100 print:hidden [@media(hover:none)]:opacity-100'
    >
      <CodeViewToggle
        label={t('code_line_numbers')}
        icon={<NumberedListIcon width={16} strokeWidth={1.5} />}
        isSelected={isLineNumbers}
        onChange={setLineNumbers}
      />
      <CodeViewToggle
        label={t('code_whitespace')}
        icon={<PilcrowIcon width={16} />}
        isSelected={isWhitespace}
        onChange={setWhitespace}
      />
      <CopyButton
        text={code}
        tooltip={t('copy_code')}
        className={BUTTON_CLASS}
        onFailed={() => notify.error(t('msg_copy_failed'))}
      />
    </div>
  )
}
