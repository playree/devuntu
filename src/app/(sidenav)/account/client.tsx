'use client'

import { AccordionSection } from '@/components/general/accordion'
import { FlexCol } from '@/components/general/flex'
import { ContentHeader } from '@/components/header'
import {
  BellIcon,
  Cog6ToothIcon,
  FingerPrintIcon,
  GoogleIcon,
  KeyIcon,
  PhotoIcon,
  PuzzlePieceIcon,
  SlackIcon,
  UserCircleIcon,
} from '@/components/icon'
import { useActionData } from '@/lib/action/action-client'
import { useLocale } from '@/locale/client'
import { Accordion, Separator } from '@heroui/react'
import { FC } from 'react'
import { AvatarSetting } from './avatar'
import { GoogleAccountLink } from './google-account'
import { MyMcpTokens } from './mcp-token'
import { NotifySettings } from './notify'
import { MyOAuthConsents } from './oauth-consents'
import { MyPasskey } from './passkey'
import { getWebPushDevices } from './server'
import { SlackAccountLink } from './slack'
import { TimezoneSetting } from './timezone'
import { WebPushSettings } from './webpush'

const defaultExpandedKeys = new Set(['avatar', 'timezone'])
export const AccountClient: FC<{
  googleAvailable: boolean
  slackAvailable: boolean
  baseUrl: string
  isMcpTokenExpirationRequired: boolean
}> = ({ googleAvailable, slackAvailable, baseUrl, isMcpTokenExpirationRequired }) => {
  const { t } = useLocale()
  /**
   * Webプッシュの端末一覧はチェックボックスの可否判定と端末一覧の両方が参照するので、
   * ここで一度だけ取得して共有する。別々に取得すると、端末を登録/削除しても片方が追従しない。
   */
  const {
    data: webPushDevices,
    isLoading: isWebPushDevicesLoading,
    refresh: refreshWebPushDevices,
  } = useActionData(getWebPushDevices)

  return (
    <FlexCol>
      <ContentHeader icon={<UserCircleIcon />} title={t('account')}></ContentHeader>
      <Accordion allowsMultipleExpanded defaultExpandedKeys={defaultExpandedKeys}>
        <AccordionSection id='avatar' icon={<PhotoIcon />} title={t('avatar')}>
          <AvatarSetting />
        </AccordionSection>
        <AccordionSection id='timezone' icon={<Cog6ToothIcon />} title={t('timezone')}>
          <TimezoneSetting />
        </AccordionSection>
        <AccordionSection id='passkey' icon={<FingerPrintIcon />} title={t('passkey')}>
          <MyPasskey />
        </AccordionSection>
        {googleAvailable && (
          <AccordionSection id='google_account' icon={<GoogleIcon />} title={t('google_account')}>
            <GoogleAccountLink />
          </AccordionSection>
        )}
        {slackAvailable && (
          <AccordionSection id='slack' icon={<SlackIcon />} title={t('slack')}>
            <SlackAccountLink />
          </AccordionSection>
        )}
        <AccordionSection id='oauth_consents' icon={<PuzzlePieceIcon />} title={t('consent_apps')}>
          <MyOAuthConsents />
        </AccordionSection>
        <AccordionSection id='mcp_token' icon={<KeyIcon />} title={t('mcp_token')}>
          <MyMcpTokens baseUrl={baseUrl} isExpirationRequired={isMcpTokenExpirationRequired} />
        </AccordionSection>
        <AccordionSection // メール通知は Slack 連携の有無に関わらず設定できるので常に表示する
          id='notify'
          icon={<BellIcon />}
          title={t('notify_settings')}
        >
          <FlexCol className='gap-4 px-1'>
            <NotifySettings slackAvailable={slackAvailable} hasWebPushDevice={!!webPushDevices?.length} />
            <Separator />
            <FlexCol // Webプッシュのチェックボックスを有効にする手段なので、通知設定と同じセクションに置く
              className='gap-2'
            >
              <div className='text-sm font-bold'>{t('notify_webpush')}</div>
              <WebPushSettings
                devices={webPushDevices}
                isDevicesLoading={isWebPushDevicesLoading}
                refreshDevices={refreshWebPushDevices}
              />
            </FlexCol>
          </FlexCol>
        </AccordionSection>
      </Accordion>
    </FlexCol>
  )
}
