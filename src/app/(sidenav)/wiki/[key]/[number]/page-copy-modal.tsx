'use client'

import { GridBox } from '@/components/general/grid'
import { InputCtrl } from '@/components/general/input'
import { usePushIfLeavable } from '@/components/general/leave-guard'
import { FormModal, type ModalBaseProps } from '@/components/general/modal'
import { DocumentDuplicateIcon } from '@/components/icon'
import { notify } from '@/components/notify'
import { parseAction } from '@/lib/action/action-client'
import { ClientError } from '@/lib/error'
import { type CopyWikiPage, scCopyWikiPage } from '@/lib/schema/schema-wiki'
import { isFlatWikiSpace, wikiPagePath } from '@/lib/wiki/wiki-rule'
import { useLocale } from '@/locale/client'
import { zodResolver } from '@hookform/resolvers/zod'
import { FC } from 'react'
import { useForm } from 'react-hook-form'
import { useWikiSpace } from '../space-context'
import { copyWikiPage } from './server'

/**
 * ページのコピー。タイトルを確かめて、元ページと同じ親の下の直後に作り、作ったページへ移る。
 * 本文・種類・タグはサーバーが元ページの保存済みの最新のものから採る
 */
export const CopyPageModal: FC<
  ModalBaseProps & { page: { id: string; title: string }; parent: { title: string } | undefined }
> = ({ state, reload, page, parent }) => {
  const { t, fet } = useLocale()
  const { space } = useWikiSpace()
  const pushIfLeavable = usePushIfLeavable()
  const {
    control,
    handleSubmit,
    formState: { isSubmitting, errors },
  } = useForm<CopyWikiPage>({
    resolver: zodResolver(scCopyWikiPage),
    mode: 'onChange',
    defaultValues: { id: page.id, title: t('wiki_copy_title', { title: page.title }) },
  })

  return (
    <FormModal
      state={state}
      onSubmit={handleSubmit(async (req) => {
        try {
          const res = await parseAction(copyWikiPage(req))
          notify.success(t('msg_added_target', { target: req.title }))
          reload()
          state.close()
          // 編集中のページからコピーしたときは、下書きを捨てて移るかを確かめる(断ればページだけ作られる)
          await pushIfLeavable(wikiPagePath({ key: space.key, number: res.number }))
        } catch (e) {
          // 深さの上限などは parseAction が通知済み。入力し直してもらうため画面はそのまま残す
          if (!(e instanceof ClientError)) {
            throw e
          }
        }
      })}
      title={{ text: t('wiki_copy_page'), icon: <DocumentDuplicateIcon /> }}
      submit={{ isPending: isSubmitting }}
    >
      <GridBox>
        {!isFlatWikiSpace(space.type) && ( // アナウンス用スペースは親を持たない
          <p className='text-muted col-span-12 truncate text-sm'>
            {parent ? t('wiki_parent_page', { title: parent.title }) : t('wiki_parent_page_root')}
          </p>
        )}
        <div className='col-span-12'>
          <InputCtrl
            control={control}
            name='title'
            constraintSchema={scCopyWikiPage}
            label={t('wiki_page_title')}
            errorMessage={fet(errors.title)}
            autoFocus
          />
        </div>
        <p className='text-muted col-span-12 text-xs'>{t('msg_wiki_page_copy')}</p>
      </GridBox>
    </FormModal>
  )
}
