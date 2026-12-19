import { AwsClient } from 'aws4fetch';
import { authConfig } from '../config/auth';

export interface Mailer {
  readonly name: string;
  sendLoginLink(to: string, url: string): Promise<void>;
}

export interface MailerEnv {
  MAILER?: string;
  APP_ORIGIN?: string;
  /** SES のリージョン（例：ap-northeast-1） */
  SES_REGION?: string;
  /** 送信元のアドレス。SES で確認済みのドメインのものに限る */
  SES_FROM?: string;
  /** シークレット。ses:SendEmail だけを許可した IAM ユーザのキー */
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
}

const isLocalOrigin = (origin: string | undefined): boolean =>
  !!origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

/**
 * 開発用。メールを送らず、ログインリンクをログに出すだけ。
 * ログにトークンが残るので、APP_ORIGIN がローカルのときしか使えないようにしている。
 */
const logMailer: Mailer = {
  name: 'log',
  async sendLoginLink(_to, url) {
    console.log(JSON.stringify({ event: 'dev_login_link', url }));
  },
};

export const LOGIN_MAIL_SUBJECT = 'GAL Chat AI のログインリンク';

export const loginMailText = (url: string): string => {
  const minutes = Math.round(authConfig.loginTokenTtlMs / 60_000);
  return [
    'GAL Chat AI へのログインリンクです。',
    `${minutes}分以内に、次のリンクを開いてください。`,
    '',
    url,
    '',
    'このメールに心当たりがない場合は、何もせずに削除してください。',
  ].join('\n');
};

export interface SesConfig {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  from: string;
}

export type FetchFn = (request: Request) => Promise<Response>;

const REGION_FORMAT = /^[a-z]{2}(-[a-z]+)+-\d$/;

/**
 * SES v2 の SendEmail を、署名つきの fetch で直接呼ぶ。
 * AWS SDK は Workers では重いので、SigV4 の署名だけを aws4fetch に任せている。
 * fetchFn を差し替えられるのは、テストでネットワークに出ずに送信内容を確かめるため。
 */
export const createSesMailer = (config: SesConfig, fetchFn: FetchFn = (req) => fetch(req)): Mailer => {
  // ホスト名の先頭は email だが、署名のサービス名は ses。推定に頼らず明示する
  const aws = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 'ses',
    region: config.region,
    // 再送の判断は呼び出し側（ユーザの再操作）に任せ、重複送信を避ける
    retries: 0,
  });
  const endpoint = `https://email.${config.region}.amazonaws.com/v2/email/outbound-emails`;

  return {
    name: 'ses',
    async sendLoginLink(to, url) {
      const body = JSON.stringify({
        FromEmailAddress: config.from,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Charset: 'UTF-8', Data: LOGIN_MAIL_SUBJECT },
            Body: { Text: { Charset: 'UTF-8', Data: loginMailText(url) } },
          },
        },
      });
      const signed = await aws.sign(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const res = await fetchFn(signed);
      if (!res.ok) {
        // AWS の応答の本文には、アカウントの情報が含まれうるので、ログにはステータスだけを残す
        console.error(JSON.stringify({ event: 'ses_send_failed', status: res.status }));
        throw new Error(`SES responded ${res.status}`);
      }
    },
  };
};

/** 設定が不正なら null（呼び出し側で「利用不可」にする） */
export const mailerFromEnv = (env: MailerEnv, fetchFn?: FetchFn): Mailer | null => {
  switch (env.MAILER ?? 'log') {
    case 'log':
      return isLocalOrigin(env.APP_ORIGIN) ? logMailer : null;
    case 'ses': {
      const { SES_REGION, SES_FROM, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = env;
      if (!SES_REGION || !REGION_FORMAT.test(SES_REGION) || !SES_FROM || !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
        return null;
      }
      return createSesMailer(
        { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY, region: SES_REGION, from: SES_FROM },
        fetchFn,
      );
    }
    default:
      return null;
  }
};
