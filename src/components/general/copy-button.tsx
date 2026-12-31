'use client'

import { Button, Tooltip } from '@heroui/react'
import { FC, useState } from 'react'
import { ClipboardDocumentCheckIcon, ClipboardDocumentIcon } from './icons'
import { useGeneralUiText } from './ui-text'
import { useCopyToClipboard } from './use-copy-to-clipboard'

/** クリップボードへコピーするアイコンボタン。コピーできたら、しばらく「コピーしました」を出す */
export const CopyButton: FC<{
  text: string
  /** 読み上げ名。未指定なら tooltip、それも無ければ GeneralUiText の copy */
  'aria-label'?: string
  /** ホバー・フォーカスで出す説明。未指定なら出さない */
  tooltip?: string
  className?: string
  onCopied?: () => void
  /**
   * このフォルダはロケールや通知(`@/components/notify`)へ依存させない方針なので、失敗の通知は呼び元に任せる。
   * 未指定なら、成功表示が出ないことで伝える
   */
  onFailed?: () => void
}> = ({ text, 'aria-label': ariaLabel, tooltip, className, onCopied, onFailed }) => {
  const uiText = useGeneralUiText()
  const { isCopied, copy, reset } = useCopyToClipboard()
  const [isTooltipOpen, setTooltipOpen] = useState(false)

  return (
    <Tooltip
      /**
       * 欄の幅や親の overflow に左右されないよう、成功表示はポータルに出す。
       * 成功表示の間は isDisabled でホバー・フォーカスに反応させず、スクロールなどで閉じる要求が来たら成功表示を消す
       */
      isDisabled={!tooltip || isCopied}
      delay={300}
      isOpen={isCopied || isTooltipOpen}
      onOpenChange={(isOpen) => {
        setTooltipOpen(isOpen)
        if (!isOpen) {
          reset()
        }
      }}
    >
      <Button
        isIconOnly
        size='sm'
        variant='ghost'
        className={className}
        aria-label={ariaLabel ?? tooltip ?? uiText.copy}
        data-copied={isCopied || undefined}
        onPress={async () => {
          if (await copy(text)) {
            setTooltipOpen(false)
            onCopied?.()
          } else {
            onFailed?.()
          }
        }}
        isDisabled={isCopied}
      >
        {isCopied ? <ClipboardDocumentCheckIcon className='text-green-400' /> : <ClipboardDocumentIcon />}
      </Button>
      <Tooltip.Content showArrow className='whitespace-nowrap'>
        {isCopied ? uiText.copied : tooltip}
      </Tooltip.Content>
    </Tooltip>
  )
}
