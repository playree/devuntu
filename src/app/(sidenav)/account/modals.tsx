'use client'

import { MultiButton, SubmitButtons } from '@/components/general/button'
import { CopyableField } from '@/components/general/copyable-field'
import { GridBox } from '@/components/general/grid'
import { InputCtrl } from '@/components/general/input'
import { FormModal, ModalBaseProps } from '@/components/general/modal'
import { NoticePanel } from '@/components/general/panel'
import { RadioCtrl } from '@/components/general/radio'
import { StepMotion, useStep } from '@/components/general/step-motion'
import { CheckIcon, KeyIcon, PencilSquareIcon } from '@/components/icon'
import { IssuedTokenView } from '@/components/issued-token-view'
import { notify } from '@/components/notify'
import { useTokenPermissionOptions } from '@/components/token-chip'
import { TokenExpiresSelect } from '@/components/token-expires-select'
import { parseAction } from '@/lib/action/action-client'
import { authClient } from '@/lib/auth/auth-client'
import { ClientError } from '@/lib/error'
import {
  DUPLICATED_MCP_TOKEN_NAME,
  MAX_MCP_TOKENS_PER_USER,
  MCP_SERVER_NAME,
  MCP_TOKEN_ENV,
  MCP_TOKEN_LIMIT_REACHED,
  mcpAddCommand,
  mcpCodexAddCommand,
  mcpOpenCodeAddCommand,
  mcpTokenExportCommand,
} from '@/lib/mcp/mcp'
import { IssueMcpToken, scIssueMcpToken, scUpdatePasskey, UpdatePasskey } from '@/lib/schema/schema-auth'
import { useLocale } from '@/locale/client'
import { zodResolver } from '@hookform/resolvers/zod'
import { AnimatePresence } from 'framer-motion'
import { FC, useState } from 'react'
import { useForm } from 'react-hook-form'
import { issueMcpToken } from './server'

export const UpdatePasskeyModal: FC<ModalBaseProps & { target: UpdatePasskey }> = ({ state, reload, target }) => {
  const { t, fet } = useLocale()

  const {
    control,
    handleSubmit,
    formState: { isSubmitting, errors },
  } = useForm<UpdatePasskey>({
    resolver: zodResolver(scUpdatePasskey),
    mode: 'onChange',
    defaultValues: {
      id: target.id,
      name: target.name,
    },
  })

  return (
    <FormModal
      state={state}
      onSubmit={handleSubmit(async (req) => {
        const { data } = await authClient.passkey.updatePasskey({
          id: req.id,
          name: req.name,
        })
        if (!data?.passkey) {
          notify.warn(t('msg_passkey_failed'))
          return
        }
        notify.success(t('msg_updated_target', { target: req.name }))
        reload()
        state.close()
      })}
      title={{ text: t('update_passkey'), icon: <PencilSquareIcon /> }}
      submit={{ isPending: isSubmitting }}
    >
      <GridBox>
        <div className='col-span-12'>
          <InputCtrl
            control={control}
            name='name'
            constraintSchema={scUpdatePasskey}
            label={t('name')}
            errorMessage={fet(errors.name)}
            autoFocus
          />
        </div>
      </GridBox>
    </FormModal>
  )
}

/**
 * ユーザー用 MCP トークンの発行。
 *
 * 平文は発行の応答でしか受け取れないので、OUTPUT ステップで一度だけ見せる。
 * 控え損ねを防ぐため、OUTPUT ではキャンセルを出さず閉じる操作だけを残す。
 */
export const IssueMcpTokenModal: FC<ModalBaseProps & { baseUrl: string; isExpirationRequired: boolean }> = ({
  state,
  reload,
  baseUrl,
  isExpirationRequired,
}) => {
  const { t, fet } = useLocale()
  const { step, forward } = useStep<'INPUT' | 'OUTPUT'>('INPUT')
  const [issued, setIssued] = useState<string>()
  const permissionOptions = useTokenPermissionOptions()

  const {
    control,
    handleSubmit,
    setError,
    formState: { isSubmitting, errors },
  } = useForm<IssueMcpToken>({
    resolver: zodResolver(scIssueMcpToken),
    mode: 'onChange',
    defaultValues: {
      name: '',
      permission: 'readWrite',
      // 人が使うトークンは期限付きを既定にする
      expires: '90',
    },
  })

  const close = () => {
    reload()
    state.close()
  }

  return (
    <FormModal
      state={state}
      // 発行中に閉じると、応答でしか受け取れない値を表示できなくなる
      isPending={isSubmitting}
      onSubmit={handleSubmit(async (req) => {
        try {
          const res = await parseAction(issueMcpToken(req), {
            handled: [DUPLICATED_MCP_TOKEN_NAME, MCP_TOKEN_LIMIT_REACHED],
          })
          setIssued(res.token)
          forward('OUTPUT')
        } catch (e) {
          if (!(e instanceof ClientError)) {
            throw e
          }
          switch (e.errorType) {
            case DUPLICATED_MCP_TOKEN_NAME:
              setError('name', { message: t('msg_duplicated_token_name') })
              return
            case MCP_TOKEN_LIMIT_REACHED:
              // 別のタブで上限に達した場合。閉じて一覧を読み直せば発行ボタンの無効化も追いつく
              notify.warn(t('msg_mcp_token_limit', { max: MAX_MCP_TOKENS_PER_USER }))
              close()
              return
            default:
              // 通知・再認証の誘導は parseAction が済ませている。同じ入力で再試行できるようモーダルは閉じない
              return
          }
        }
      })}
      title={{ text: t('issue_token'), icon: <KeyIcon /> }}
      size='lg' // 発行後に出す登録コマンドが長いので、既定の md より1段階広くする
      hiddenCloseButton={step.id === 'OUTPUT'}
      footer={
        step.id === 'OUTPUT' ? (
          <MultiButton icon={<CheckIcon />} onPress={close}>
            {t('ok')}
          </MultiButton>
        ) : (
          <SubmitButtons isPending={isSubmitting} label={t('issue_token')} />
        )
      }
    >
      <div
        /**
         * 発行の前後でモーダルの高さが変わらないよう、内容の多い OUTPUT 側に高さを合わせる。
         * スマホ幅では折り返しが増えて OUTPUT が高くなるので、その分だけ広く取る
         */
        className='min-h-108 overflow-hidden sm:min-h-93'
      >
        <AnimatePresence mode='wait' custom={step.direction}>
          {step.id === 'INPUT' && (
            <StepMotion direction={step.direction} key='step_input'>
              <GridBox>
                <div className='col-span-12'>
                  <InputCtrl
                    control={control}
                    name='name'
                    constraintSchema={scIssueMcpToken}
                    label={t('name')}
                    errorMessage={fet(errors.name)}
                    autoFocus
                  />
                </div>
                <div className='col-span-12 sm:col-span-6'>
                  <RadioCtrl
                    control={control}
                    name='permission'
                    label={t('token_permission')}
                    help={t('msg_mcp_token_permission')}
                    options={Object.entries(permissionOptions).map(([value, label]) => ({ value, label }))}
                  />
                </div>
                <div className='col-span-12 sm:col-span-6'>
                  <TokenExpiresSelect control={control} name='expires' isRequired={isExpirationRequired} />
                </div>
              </GridBox>
            </StepMotion>
          )}

          {step.id === 'OUTPUT' && issued && (
            <StepMotion direction={step.direction} key='step_output'>
              <IssuedTokenView
                token={issued}
                tokenLabel={t('mcp_token')}
                // タブを切り替えてもモーダルの高さが跳ねないよう、内容の多い Codex 側に合わせる
                panelClassName='min-h-69 sm:min-h-56'
                claudeCommand={
                  <CopyableField
                    text={mcpAddCommand(baseUrl, issued, MCP_SERVER_NAME, 'user')}
                    label={t('mcp_add_command')}
                    isMultiline
                  />
                }
                codexCommand={
                  <GridBox>
                    <div className='col-span-12'>
                      <CopyableField
                        text={mcpCodexAddCommand(baseUrl, MCP_SERVER_NAME, MCP_TOKEN_ENV)}
                        label={t('mcp_add_command')}
                        isMultiline
                      />
                    </div>
                    <div className='col-span-12'>
                      <CopyableField
                        text={mcpTokenExportCommand(MCP_TOKEN_ENV, issued)}
                        label={t('mcp_token_env_command')}
                      />
                    </div>
                    <div className='col-span-12'>
                      <NoticePanel className='text-xs'>{t('msg_mcp_token_env')}</NoticePanel>
                    </div>
                  </GridBox>
                }
                opencodeCommand={
                  <CopyableField
                    text={mcpOpenCodeAddCommand(baseUrl, issued, MCP_SERVER_NAME, true)}
                    label={t('mcp_add_command')}
                    isMultiline
                  />
                }
              />
            </StepMotion>
          )}
        </AnimatePresence>
      </div>
    </FormModal>
  )
}
