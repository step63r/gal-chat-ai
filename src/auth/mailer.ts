export interface Mailer {
  readonly name: string;
  sendLoginLink(to: string, url: string): Promise<void>;
}

export interface MailerEnv {
  MAILER?: string;
  APP_ORIGIN?: string;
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

/** 設定が不正なら null（呼び出し側で「利用不可」にする） */
export const mailerFromEnv = (env: MailerEnv): Mailer | null => {
  switch (env.MAILER ?? 'log') {
    case 'log':
      return isLocalOrigin(env.APP_ORIGIN) ? logMailer : null;
    default:
      // 実際の送信サービス（SES など）はマイルストーン9で追加する
      return null;
  }
};
