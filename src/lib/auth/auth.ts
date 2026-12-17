import { createCimdClientDiscovery } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { oauthProvider } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import { APIError, betterAuth, type BetterAuthPlugin, GoogleProfile } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { nextCookies } from 'better-auth/next-js'
import { admin, emailOTP, genericOAuth, type GenericOAuthConfig, jwt, slack, twoFactor } from 'better-auth/plugins'
import { decodeJwt } from 'jose'
import { headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { uuidv7 } from 'uuidv7'
import { nowDate } from '../day'
import { envu } from '../env-util'
import { CALENDAR_READONLY_SCOPE, GOOGLE_ACCOUNT_PROVIDER_ID } from '../google/google-calendar'
import { logger } from '../logger'
import { sendEmailOtp } from '../mail'
import { isAuthorizeRequestBody, withFreshMaxAge } from '../oauth/oauth-authorize'
import { cimdClientHost } from '../oauth/oauth-cimd'
import { isCimdClientEnabled } from '../oauth/oauth-cimd-policy'
import { isAllowedRegistration } from '../oauth/oauth-registration'
import { idTokenStandardClaims, toPublicAvatarUrl } from '../oauth/oidc-claims'
import { prisma } from '../prisma'
import { makeUrl } from '../server-utils'
import { SLACK_PROVIDER_ID } from '../slack/slack'
import { slackUserInfo } from '../slack/slack-server'
import { authConfig } from './auth-config'
import { MCP_RESOURCE, MCP_SCOPES } from './mcp-scope'
import { sendEmailOtpAfterResponse } from './otp-mail'
import { requiresTwoFaSetup } from './two-fa'
import { isUserBanned, type UserBanStatus } from './user-access'
import { resolveSyncedProfile } from './user-sync'

/**
 * DCR で追加で受け付けるリダイレクトURI。
 * 読めない値が混ざっていたら許可リストごと無効にし、ループバック等だけを受け付ける。
 */
const dcrAllowedRedirectUris = (): string[] => {
  try {
    return envu.server.OIDC_DCR_ALLOWED_REDIRECT_URIS
  } catch (error) {
    logger.error({ error }, 'OIDC_DCR_ALLOWED_REDIRECT_URIS is invalid. Only local redirect URIs are allowed')
    return []
  }
}

/**
 * 動的クライアント登録(RFC 7591)の受け入れポリシー。
 *
 * `POST /oauth2/register` は未認証で叩ける。ここでリダイレクトURIをローカルに閉じたものと
 * 管理者が許可したもの(`OIDC_DCR_ALLOWED_REDIRECT_URIS`)だけに絞り、
 * 併せて `application_type` を native に倒す(未指定だと web 扱いになり、ループバックのURIが
 * `invalid_redirect_uri` で弾かれてしまう)。
 */
const dcrPolicy = {
  id: 'dcr-policy',
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/oauth2/register',
        handler: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as { redirect_uris?: unknown } | undefined
          if (!isAllowedRegistration(body?.redirect_uris, dcrAllowedRedirectUris())) {
            logger.info({ redirectUris: body?.redirect_uris }, 'dcr rejected')
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_redirect_uri',
              error_description: 'redirect_uris must be loopback, private-use scheme, or administrator-allowed URIs',
            })
          }
          return { context: { body: { ...body, application_type: 'native' } } }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin

const cimdDiscovery = envu.server.OIDC_CIMD_ENABLED
  ? createCimdClientDiscovery({
      fetchClientMetadataResource,
      metadataProfile: 'mcp-2026-07-28',
      onClientCreated: ({ client }) => {
        logger.info({ host: cimdClientHost(client.clientId), clientName: client.name }, 'cimd client registered')
      },
    })
  : undefined

/**
 * OAuth の認可コードを発行する前に、利用停止と 2FA の設定を確かめる。
 * 同意済みのクライアントは同意画面を経由せずにコードが出るため、認可の入口で判定する。
 */
const authorizeSessionPolicy = {
  id: 'authorize-session-policy',
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/oauth2/authorize',
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx)
          if (!session) {
            return
          }
          // フック内のセッションはプラグインの追加フィールドが型に乗らない
          const user = session.user as typeof session.user &
            UserBanStatus & { isAgent?: boolean; twoFactorEnabled?: boolean | null }
          if (user.isAgent || isUserBanned(user)) {
            throw new APIError('FORBIDDEN', { code: 'INVALID_SESSION', message: 'user unavailable' })
          }
          if (requiresTwoFaSetup(user)) {
            logger.info({ userId: user.id }, 'oauth authorize rejected: 2fa not enabled')
            throw new APIError('FORBIDDEN', {
              code: 'TWO_FACTOR_REQUIRED',
              message: 'two-factor authentication required',
            })
          }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin

/**
 * `offline_access` を求める認可にセッションの鮮度を要求する(`oauth-authorize.ts`)。
 *
 * 認可要求へ `max_age` を差し込み、判定と再認証への誘導を oauth-provider に任せる。
 * 同意の確定も内部で `/oauth2/authorize` をフック付きで再実行するので、ここを通る。
 * POST の authorize はパラメータを body から読むため、authorize の要求らしい body にも差し込む。
 */
const freshAuthorizePolicy = {
  id: 'fresh-authorize-policy',
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/oauth2/authorize',
        handler: createAuthMiddleware(async (ctx) => {
          const freshAge = envu.server.SESSION_FRESH_AGE
          const query = withFreshMaxAge(ctx.query, freshAge)
          const body = isAuthorizeRequestBody(ctx.body) ? withFreshMaxAge(ctx.body, freshAge) : undefined
          if (!query && !body) {
            return
          }
          return { context: { ...(query && { query }), ...(body && { body }) } }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin

const oauthConfigs: GenericOAuthConfig[] = []
if (
  !!envu.server.MAIN_DEVUNTU_URL &&
  !!envu.server.MAIN_DEVUNTU_CLIENT_ID &&
  !!envu.server.MAIN_DEVUNTU_CLIENT_SECRET
) {
  oauthConfigs.push({
    providerId: 'devuntu',
    clientId: envu.server.MAIN_DEVUNTU_CLIENT_ID,
    clientSecret: envu.server.MAIN_DEVUNTU_CLIENT_SECRET,
    discoveryUrl: new URL('.well-known/openid-configuration', envu.server.MAIN_DEVUNTU_URL).toString(),
    scopes: ['openid', 'profile', 'email'],
    overrideUserInfo: true,
    pkce: true,
    mapProfileToUser: async (profile) => {
      logger.debug({ profile }, 'provider.devuntu')
      return resolveSyncedProfile(profile.email, { name: profile.name, image: profile.image })
    },
  })
}

// カレンダー連携用の Google プロバイダ(ログイン用 'google' とは分離)
// refresh token を確実に得るため access_type=offline + prompt=consent を指定
if (!!envu.server.GOOGLE_CLIENT_ID && !!envu.server.GOOGLE_CLIENT_SECRET) {
  oauthConfigs.push({
    providerId: GOOGLE_ACCOUNT_PROVIDER_ID,
    clientId: envu.server.GOOGLE_CLIENT_ID,
    clientSecret: envu.server.GOOGLE_CLIENT_SECRET,
    discoveryUrl: 'https://accounts.google.com/.well-known/openid-configuration',
    // 'profile' は必須。無いと userinfo に name が返らず better-auth が name_is_missing で失敗する
    scopes: ['openid', 'profile', 'email', CALENDAR_READONLY_SCOPE],
    pkce: true,
    accessType: 'offline',
    prompt: 'consent',
    disableSignUp: true,
  })
}

// Slack 通知の宛先を特定するための連携(Sign in with Slack / OIDC)。
// ここで得るトークンはプロフィール取得専用で、DM 送信には使えない(送信は Bot トークン)。
// 必要なのは Slack ユーザーID(`U...`)だけで、slackUserInfo が返す sub が
// プリセットの accountSubject 経由で account.accountId に入る。
if (!!envu.server.SLACK_CLIENT_ID && !!envu.server.SLACK_CLIENT_SECRET) {
  oauthConfigs.push({
    ...slack({
      clientId: envu.server.SLACK_CLIENT_ID,
      clientSecret: envu.server.SLACK_CLIENT_SECRET,
      // 'profile' が無いと userinfo に name が返らず better-auth が name_is_missing で失敗する
      scopes: ['openid', 'profile', 'email'],
      pkce: true,
      disableSignUp: true,
    }),
    providerId: SLACK_PROVIDER_ID,
    // プリセットの実装は Slack が 200 + `ok:false` を返す失敗を検出できないので差し替える
    getUserInfo: slackUserInfo,
    // 認可画面のワークスペースを固定する(該当ワークスペースで認証済みなら同意を省ける)
    ...(envu.server.SLACK_TEAM_ID && { authorizationUrlParams: { team: envu.server.SLACK_TEAM_ID } }),
  })
}

/**
 * 2要素認証。
 *
 * このプラグインが持つ hook は `/sign-in/email` のチャレンジ差し替え 1 つだけで、
 * user.twoFactorEnabled が true なら必ずセッションを破棄して OTP 入力を要求する。
 * TWO_FA_REQUIRED=false ではその hook を外し、過去に有効化した利用者も含めて 2FA を実行しない。
 *
 * プラグイン自体を登録から外すと user.twoFactorEnabled のフィールド定義(型)まで失われるため、
 * 登録は常に行う。twoFactorEnabled と TwoFactor テーブルはそのまま残り、
 * TWO_FA_REQUIRED=true に戻せば元の動作に戻る。
 */
const twoFactorPlugin = {
  ...twoFactor({
    // skipVerificationOnEnable: true,
    otpOptions: {
      sendOTP: async ({ user: { locale = '', email }, otp }) => {
        await sendEmailOtp({ locale, to: email, otp })
      },
    },
  }),
  ...(!envu.server.TWO_FA_REQUIRED && { hooks: {} }),
}

const emailOtpPlugin = emailOTP({
  disableSignUp: true,
  sendVerificationOTP: async ({ email, otp, type }) => {
    // エージェントはログインできないので、宛先の存在を探る手段にもしない
    const user = await prisma.user.findUnique({ where: { email }, select: { locale: true, isAgent: true } })
    logger.debug({ email, type, user }, 'sendVerificationOTP')
    if (user && !user.isAgent) {
      await sendEmailOtpAfterResponse({ locale: user.locale, to: email, otp })
    }
  },
})

/**
 * パスワード認証が有効な運用では、メール OTP の HTTP 経路をすべて塞ぐ。
 *
 * 2FA の hook は `/sign-in/email-otp` を対象にせず、OTP によるパスワード再設定も開いているため、
 * 残すとメールボックスだけでパスワード + 2FA を迂回できる。2FA の OTP(`/two-factor/*`)は別経路。
 * プラグインの定義から導出し、better-auth の更新で増えたエンドポイントも塞ぐ(serverOnly は path を持たない)。
 */
const emailOtpDisabledPaths = envu.server.PASSWORDLESS_AUTH_ENABLED
  ? []
  : Object.values(emailOtpPlugin.endpoints).flatMap((endpoint) => (endpoint.path ? [endpoint.path] : []))

// 管理操作はアプリ側の認可を通す。disabledPaths は HTTP にだけ適用され、auth.api は引き続き使える。
const adminPlugin = admin()
const adminDisabledPaths = Object.values(adminPlugin.endpoints).map((endpoint) => endpoint.path)

export const auth = betterAuth({
  appName: envu.server.NEXT_PUBLIC_APP_NAME,
  /**
   * 標準の `/update-user` はセッションだけで `name` / `image` を任意の値に書き換えられる。
   * `image` は公開アバター配信の判定と削除対象に使うため、他人の添付を公開・削除できてしまう。
   * プロフィールの変更は Server Action 経由に限る。
   */
  disabledPaths: ['/update-user', ...emailOtpDisabledPaths, ...adminDisabledPaths],
  session: {
    expiresIn: envu.server.SESSION_EXPIRES_IN,
    freshAge: envu.server.SESSION_FRESH_AGE,
  },
  database: prismaAdapter(prisma, {
    provider: 'postgresql',
  }),
  advanced: {
    database: {
      generateId: () => uuidv7(),
    },
  },
  logger: {
    level: 'warn',
    log: (level, message, ...args) => logger['warn'](message, ...args),
  },
  user: {
    additionalFields: {
      locale: {
        type: 'string',
        required: false,
        input: false,
      },
      timezone: {
        type: 'string',
        required: false,
        input: false,
      },
      lastLoginAt: {
        type: 'date',
        required: false,
        input: false,
      },
      nameLocked: {
        type: 'boolean',
        required: false,
        input: false,
      },
      isAgent: {
        type: 'boolean',
        defaultValue: false,
        input: false,
      },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ['google'],
      // ローカルの emailVerified は OTP サインインか 2FA 完了でしか立たない。
      // パスワード認証かつ 2FA 不要の運用だけは作成直後の false が残り続けるため、
      // そのケースに限りプロバイダ側の検証に委ねる
      requireLocalEmailVerified: envu.server.TWO_FA_REQUIRED || envu.server.PASSWORDLESS_AUTH_ENABLED,
    },
  },
  emailAndPassword: {
    enabled: !envu.server.PASSWORDLESS_AUTH_ENABLED,
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user, ctx) => {
          const path = ctx?.path
          const provider = ctx?.params?.id
          logger.debug({ path, provider }, 'databaseHooks.user.create.before')

          if (path !== '/admin/create-user') {
            // ユーザーの自動作成

            // 基本的に許可しない
            throw new APIError('BAD_REQUEST', { code: 'USER_NOT_EXIST', message: 'user not exist' })
          }
        },
      },
      update: {
        after: async (user) => {
          logger.debug({ user }, 'update')
          if (!user.emailVerified && user.twoFactorEnabled) {
            // 2FA完了後にemailVerifiedを更新
            await prisma.user.update({
              where: { id: user.id },
              data: { emailVerified: true },
            })
          }
        },
      },
    },
    session: {
      create: {
        /**
         * AIエージェント用ユーザーの Web ログインを止める。
         *
         * パスワード / OTP / パスキー / ソーシャル / `/oauth2/authorize` はいずれも
         * セッション生成を通るため、経路ごとに塞がずここ 1 箇所で拒否する。
         * MCP のトークンはセッションを作らないので影響を受けない。
         */
        before: async (session) => {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { isAgent: true },
          })
          if (user?.isAgent) {
            logger.info({ userId: session.userId }, 'agent user sign-in rejected')
            throw new APIError('FORBIDDEN', { code: 'AGENT_USER', message: 'agent user cannot sign in' })
          }
        },
        after: async (session) => {
          await prisma.user.update({
            where: { id: session.userId },
            data: { lastLoginAt: nowDate() },
          })
        },
      },
    },
  },
  socialProviders: {
    ...(!!envu.server.GOOGLE_CLIENT_ID && !!envu.server.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: envu.server.GOOGLE_CLIENT_ID,
            clientSecret: envu.server.GOOGLE_CLIENT_SECRET,
            overrideUserInfoOnSignIn: true,
            // ログイン用途。毎回の同意画面を避けるため consent は付けない
            // (refresh token が必要なカレンダー連携は 'google-account' プロバイダで別途取得)
            getUserInfo: async (token) => {
              if (!token.idToken) {
                return null
              }
              const user = decodeJwt(token.idToken) as GoogleProfile

              // ドメインチェック
              const domain = user.email?.split('@')[1]
              if (!user.email_verified || !domain || !envu.server.GOOGLE_ALLOWED_DOMAINS.includes(domain)) {
                return null
              }

              return {
                user: {
                  ...(await resolveSyncedProfile(user.email, { name: user.name, image: user.picture })),
                  email: user.email,
                  emailVerified: user.email_verified,
                },
                data: user,
              }
            },
          },
        }
      : {}),
  },
  plugins: [
    adminPlugin,
    emailOtpPlugin,
    twoFactorPlugin,
    passkey({
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
    }),
    jwt(),
    oauthProvider({
      loginPage: authConfig.path.signIn,
      consentPage: '/consent',
      extensions: cimdDiscovery
        ? [
            {
              clientDiscovery: {
                ...cimdDiscovery,
                resolve(ctx, clientId, existingClient) {
                  // キャッシュ済みの文書にも管理者の設定を適用する。
                  if (!isCimdClientEnabled(clientId)) {
                    return Promise.resolve(null)
                  }
                  if (existingClient?.disabled) {
                    return Promise.resolve(existingClient)
                  }
                  return cimdDiscovery.resolve(ctx, clientId, existingClient)
                },
              },
            },
          ]
        : undefined,
      scopes: [...MCP_SCOPES],
      // MCP 側の維持期間はWebログインセッションから独立させる(offline_access は MCP_SCOPES にのみ含む)
      refreshTokenExpiresIn: envu.server.MCP_REFRESH_TOKEN_EXPIRES_IN,
      // oauth-provider 1.7 以降、標準クレームは userinfo 専用になった。
      // ID token しか読まないクライアント(NetBird の Dex コネクタ等)向けに載せ直す
      customIdTokenClaims: ({ user, scopes }) => idTokenStandardClaims(user, scopes),

      /**
       * userinfo エンドポイントは `picture` に `User.image` をそのまま出す。
       * その値は相対パスかつ配信にログインが要るのでクライアントからは読めない。
       */
      customUserInfoClaims: ({ user }) => (user.image ? { picture: toPublicAvatarUrl(user.image) } : {}),

      /**
       * クライアント管理API(`/oauth2/create-client` など)を管理者だけに開く。
       * 未設定だとセッションがあるだけで通ってしまい、ログインできる利用者なら誰でも
       * 自分の OAuth クライアントを登録できる。
       */
      clientPrivileges: ({ user }) => user?.role === 'admin',

      /**
       * 動的クライアント登録(RFC 7591)。MCP クライアントは事前設定を持てないので未認証で開く。
       * 登録できてもデータは読めない。実際のアクセスは authorize でのログインと同意、
       * および /api/mcp 側の権限チェックで守る。受け入れる範囲は dcrPolicy で絞っている。
       */
      allowDynamicClientRegistration: envu.server.OIDC_DCR_ENABLED,
      allowUnauthenticatedClientRegistration: envu.server.OIDC_DCR_ENABLED,
      clientRegistrationDefaultScopes: [...MCP_SCOPES],

      // enforcePerClientResources(既定 true)により、リンクされたクライアントだけがこのリソースを
      // 要求できる。既存の OIDC ログイン用クライアントはリンクされないので MCP トークンを取れない
      resources: [{ identifier: MCP_RESOURCE, name: 'Devuntu MCP', allowedScopes: [...MCP_SCOPES] }],
      clientRegistrationDefaultResources: [MCP_RESOURCE],
    }),
    dcrPolicy,
    authorizeSessionPolicy,
    freshAuthorizePolicy,
    genericOAuth({
      config: oauthConfigs,
    }),
    nextCookies(),
  ],
})

export const getServerSession = async () => {
  const session = await auth.api.getSession({
    headers: await headers(),
  })
  return session && !session.user.isAgent && !isUserBanned(session.user) ? session : null
}

/** ルートハンドラ用のセッション取得。2FA の設定が済んでいないセッションは無いものとして扱う */
export const getActiveSession = async () => {
  const session = await getServerSession()
  return session && !requiresTwoFaSetup(session.user) ? session : null
}

export const redirectSignIn = (callbackURL?: string) =>
  NextResponse.redirect(makeUrl(authConfig.path.signIn, callbackURL ? { cb: callbackURL } : undefined))

export const redirectTwoFaEnable = (callbackURL?: string) =>
  NextResponse.redirect(makeUrl(authConfig.path.signIn, callbackURL ? { cb: callbackURL, mode: '2FA' } : undefined))
