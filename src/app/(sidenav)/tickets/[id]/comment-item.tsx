'use client'

import { AccordionSection } from '@/components/general/accordion'
import { MultiButton } from '@/components/general/button'
import { getFieldConstraints } from '@/components/general/field-constraints'
import { Panel } from '@/components/general/panel'
import { CheckIcon, PencilSquareIcon, ReplyIcon, TrashIcon } from '@/components/icon'
import { MarkdownInput } from '@/components/markdown/markdown-editor'
import { MarkdownView } from '@/components/markdown/markdown-view'
import type { MentionCandidate } from '@/components/markdown/mention-menu'
import { notify } from '@/components/notify'
import { CommentTypeIcon } from '@/components/ticket/comment-type-icon'
import { MentionChips } from '@/components/ticket/mention-chips'
import { DecisionChip } from '@/components/ticket/ticket-chip'
import { TicketExportMenu } from '@/components/ticket/ticket-export-menu'
import { parseAction } from '@/lib/action/action-client'
import { useUserTimezone } from '@/lib/auth/use-timezone'
import { dayformat } from '@/lib/day'
import { ClientError } from '@/lib/error'
import { scCreateTicketComment } from '@/lib/schema/schema-ticket'
import { TICKET_COMMENT_TYPE_LOCALE } from '@/lib/ticket/ticket-enum'
import { commentAnchorId } from '@/lib/ticket/ticket-id'
import { canDeleteComment, COMMENT_HAS_OTHERS_REPLIES } from '@/lib/ticket/ticket-permission'
import { useConfirmAction } from '@/lib/use-confirm-action'
import { useLocale } from '@/locale/client'
import { Accordion } from '@heroui/react'
import { FC, ReactNode, useState } from 'react'
import { tv } from 'tailwind-variants'
import { ChildProposalView } from './child-proposal'
import { addTicketComment, deleteTicketComment, GetTicketReturnType, updateTicketComment } from './server'

type Ticket = NonNullable<GetTicketReturnType>
export type Comment = Omit<Ticket['comments'][number], 'replies'>

/** コメントの文字数上限(MDXEditor には maxLength 属性が無いのでスキーマから取る) */
const MAX_COMMENT_LENGTH = getFieldConstraints(scCreateTicketComment, 'content').maxLength

/** 投稿・返信・編集で共通のチェック(MDXEditor には maxLength 属性が無いためここで見る) */
const isSubmittable = (draft: string) =>
  !!draft.trim() && (MAX_COMMENT_LENGTH === undefined || draft.length <= MAX_COMMENT_LENGTH)

/** 通知のリンクから開いた 1 件を目立たせる枠(かんばんの選択カードと同じ表現) */
const commentStyles = tv({
  variants: {
    isTarget: { true: 'ring-2 ring-blue-500' },
  },
})

/** コメント 1 件。投稿者本人なら編集できる */
export const CommentItem: FC<{
  comment: Comment
  ticketId: string
  boardId: string
  /** `@` 入力時のメンション候補(そのボードのメンバー) */
  mentionCandidates: MentionCandidate[]
  canDelete: boolean
  /** 他人の返信が付いている(返信自身は常に false) */
  hasOthersReplies?: boolean
  /** 通知のリンク(`#comment-<id>`)で指されている 1 件 */
  isTarget: boolean
  refresh: () => Promise<void>
  /** 本文の下に置く操作(承認/差し戻しボタン) */
  footer?: ReactNode
}> = ({
  comment,
  ticketId,
  boardId,
  mentionCandidates,
  canDelete,
  hasOthersReplies = false,
  isTarget,
  refresh,
  footer,
}) => {
  const { t } = useLocale()
  const tz = useUserTimezone()
  const confirmAction = useConfirmAction()
  const [isEditing, setEditing] = useState(false)
  const [draft, setDraft] = useState(comment.content)
  const [isSaving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    try {
      await parseAction(updateTicketComment({ id: comment.id, content: draft }))
      notify.success(t('msg_saved'))
      // 表示モードへ戻すのはサーバー値が届いた後。先に戻すと旧本文が一瞬見える
      await refresh()
      setEditing(false)
    } catch {
      // エラー表示は parseAction 側で済んでいる。入力中の内容を失わせないため編集状態は維持する
    } finally {
      setSaving(false)
    }
  }

  const remove = () =>
    confirmAction(
      { title: t('confirm_deletion'), text: t('msg_confirm_deletion', { target: t('comment') }) },
      async () => {
        try {
          await parseAction(deleteTicketComment({ id: comment.id }))
        } catch (e) {
          // 表示した後に他人の返信が付いた。削除ボタンを出さない状態へ読み直す
          if (e instanceof ClientError && e.errorType === COMMENT_HAS_OTHERS_REPLIES) {
            await refresh()
          }
          throw e
        }
        notify.success(t('msg_deleted_target', { target: t('comment') }))
        await refresh()
      },
    )

  return (
    <Panel // 通知の URL から直接開けるよう、コメント単位のアンカーを置く
      variant='shadow'
      id={commentAnchorId(comment.id)}
      className={commentStyles({ isTarget })}
    >
      <div className='text-muted flex items-center gap-2 text-xs'>
        <span className='font-medium'>{comment.authorName || t('no_name')}</span>
        <span className='font-mono'>{dayformat(comment.createdAt, 'tz-minute', tz)}</span>
        {comment.decision && <DecisionChip value={comment.decision} />}
        <div className='ml-auto flex gap-0.5'>
          {comment.type && !isEditing && (
            <TicketExportMenu // 種別付き(プラン/報告書/アナウンス)だけを出力できる。通常のコメントは単体で残す用途が無いので出さない
              ticketId={ticketId}
              commentId={comment.id}
              variant='outline'
              className='h-7 w-7 rounded-sm'
            />
          )}
          {comment.isMine && !isEditing && (
            <MultiButton
              isIconOnly
              size='sm'
              variant='outline'
              className='h-7 w-7 rounded-sm'
              tooltip={t('update')}
              icon={<PencilSquareIcon width={16} />}
              onPress={() => {
                setDraft(comment.content)
                setEditing(true)
              }}
            />
          )}
          {canDeleteComment({ isMine: comment.isMine, canDelete, hasOthersReplies }) && (
            <MultiButton
              isIconOnly
              size='sm'
              variant='outline'
              className='h-7 w-7 rounded-sm'
              tooltip={t('delete')}
              icon={<TrashIcon width={16} className='text-red-400' />}
              onPress={remove}
            />
          )}
        </div>
      </div>

      {isEditing ? (
        <div className='mt-2 space-y-2'>
          <MarkdownInput
            allowImages
            defaultValue={comment.content}
            onChange={setDraft}
            length={draft.length}
            maxLength={MAX_COMMENT_LENGTH}
            label={t('comment')}
            uploadOwner={{ kind: 'board', boardId }}
            mentionCandidates={mentionCandidates}
          />
          <div className='flex justify-end gap-2'>
            <MultiButton variant='ghost' size='sm' onPress={() => setEditing(false)}>
              {t('cancel')}
            </MultiButton>
            <MultiButton
              size='sm'
              icon={<CheckIcon width={16} />}
              isPending={isSaving}
              isDisabled={!isSubmittable(draft)}
              onPress={save}
            >
              {t('save')}
            </MultiButton>
          </div>
        </div>
      ) : comment.type ? (
        // plan / report は長文になりやすいので折りたたみ、デフォルトは閉じておく。アナウンスは読ませたいので開いておく
        <Accordion defaultExpandedKeys={comment.type === 'announcement' ? ['body'] : []} hideSeparator className='mt-1'>
          <AccordionSection
            id='body'
            icon={<CommentTypeIcon type={comment.type} />}
            title={t(TICKET_COMMENT_TYPE_LOCALE[comment.type])}
            bodyClassName='px-0'
          >
            <MarkdownView body={comment.content} mentionUsers={mentionCandidates} />
          </AccordionSection>
        </Accordion>
      ) : (
        <MarkdownView body={comment.content} className='mt-1' mentionUsers={mentionCandidates} />
      )}

      {comment.proposal && !isEditing && <ChildProposalView proposal={comment.proposal} />}
      <MentionChips names={comment.mentionedNames} className='mt-2' />
      {footer && !isEditing && <div className='mt-2'>{footer}</div>}
    </Panel>
  )
}

/** 返信ボタン + 返信フォーム。返信自体には出さない(スレッドは 1 階層のみ)ため親コメント側にのみ置く */
export const CommentReplyAction: FC<{
  ticketId: string
  parentId: string
  boardId: string
  /** `@` 入力時のメンション候補(そのボードのメンバー) */
  mentionCandidates: MentionCandidate[]
  refresh: () => Promise<void>
}> = ({ ticketId, parentId, boardId, mentionCandidates, refresh }) => {
  const { t } = useLocale()
  const [isReplying, setReplying] = useState(false)
  const [replyDraft, setReplyDraft] = useState('')
  const [isReplyPosting, setReplyPosting] = useState(false)

  const postReply = async () => {
    setReplyPosting(true)
    try {
      await parseAction(addTicketComment({ ticketId, content: replyDraft, parentId }))
      notify.success(t('msg_added_comment'))
      setReplyDraft('')
      setReplying(false)
      await refresh()
    } catch {
      // エラー表示は parseAction 側で済んでいる。再投稿できるよう draft は消さない
    } finally {
      setReplyPosting(false)
    }
  }

  return isReplying ? (
    <div className='space-y-2 pb-2'>
      <MarkdownInput
        allowImages
        defaultValue=''
        onChange={setReplyDraft}
        length={replyDraft.length}
        maxLength={MAX_COMMENT_LENGTH}
        label={t('reply')}
        uploadOwner={{ kind: 'board', boardId }}
        mentionCandidates={mentionCandidates}
      />
      <div className='flex justify-end gap-2'>
        <MultiButton variant='ghost' size='sm' onPress={() => setReplying(false)}>
          {t('cancel')}
        </MultiButton>
        <MultiButton
          size='sm'
          icon={<CheckIcon width={16} />}
          isPending={isReplyPosting}
          isDisabled={!isSubmittable(replyDraft)}
          onPress={postReply}
        >
          {t('send')}
        </MultiButton>
      </div>
    </div>
  ) : (
    <MultiButton
      className='mb-2'
      variant='outline'
      icon={<ReplyIcon width={16} />}
      size='sm'
      onPress={() => setReplying(true)}
    >
      {t('reply')}
    </MultiButton>
  )
}
