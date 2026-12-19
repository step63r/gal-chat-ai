import { describe, expect, it, vi } from 'vitest';
import { LOGIN_MAIL_SUBJECT, createSesMailer, mailerFromEnv } from '../src/auth/mailer';

// AWS のドキュメントに載っている例の値。実在のキーではない
const config = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'ap-northeast-1',
  from: 'GAL Chat AI <no-reply@example.com>',
};
const LINK = 'https://example.com/auth/verify.html#token=abcdefghijklmnopqrstuvwxyz';

const capture = (status = 200) => {
  const requests: Request[] = [];
  const fetchFn = vi.fn(async (req: Request) => {
    requests.push(req);
    return new Response('{}', { status });
  });
  return { requests, fetchFn };
};

describe('createSesMailer', () => {
  it('SES v2 の SendEmail に、SigV4 で署名した JSON を POST する', async () => {
    const { requests, fetchFn } = capture();
    await createSesMailer(config, fetchFn).sendLoginLink('taro@example.com', LINK);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const req = requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://email.ap-northeast-1.amazonaws.com/v2/email/outbound-emails');
    expect(req.headers.get('content-type')).toBe('application/json');

    const auth = req.headers.get('authorization') ?? '';
    expect(auth).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(auth).toMatch(/Credential=AKIDEXAMPLE\/\d{8}\/ap-northeast-1\/ses\/aws4_request/);
    expect(auth).toMatch(/SignedHeaders=[^,]*host/);
    expect(auth).toMatch(/Signature=[0-9a-f]{64}$/);
    expect(req.headers.get('x-amz-date')).toMatch(/^\d{8}T\d{6}Z$/);
    // 秘密鍵そのものはどこにも載せない
    expect(auth).not.toContain(config.secretAccessKey);

    const body = (await req.json()) as {
      FromEmailAddress: string;
      Destination: { ToAddresses: string[] };
      Content: { Simple: { Subject: { Charset: string; Data: string }; Body: { Text: { Charset: string; Data: string } } } };
    };
    expect(body.FromEmailAddress).toBe(config.from);
    expect(body.Destination.ToAddresses).toEqual(['taro@example.com']);
    expect(body.Content.Simple.Subject).toEqual({ Charset: 'UTF-8', Data: LOGIN_MAIL_SUBJECT });
    expect(body.Content.Simple.Body.Text.Charset).toBe('UTF-8');
    expect(body.Content.Simple.Body.Text.Data).toContain(LINK);
    expect(body.Content.Simple.Body.Text.Data).toContain('15分');
    expect(body.Content.Simple.Body.Text.Data).toContain('心当たりがない');
  });

  it.each([400, 403, 429, 500])('SES が %i を返したら例外にする（呼び出し側で 503 にするため）', async (status) => {
    const { fetchFn } = capture(status);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createSesMailer(config, fetchFn).sendLoginLink('taro@example.com', LINK)).rejects.toThrow();
    // 再送はしない（同じメールを何通も送らないため）
    expect(fetchFn).toHaveBeenCalledTimes(1);
    errorLog.mockRestore();
  });
});

describe('mailerFromEnv（ses）', () => {
  const full = {
    MAILER: 'ses',
    APP_ORIGIN: 'https://example.com',
    SES_REGION: 'ap-northeast-1',
    SES_FROM: 'no-reply@example.com',
    AWS_ACCESS_KEY_ID: config.accessKeyId,
    AWS_SECRET_ACCESS_KEY: config.secretAccessKey,
  };

  it('設定がそろっていれば ses を返す', () => {
    expect(mailerFromEnv(full)?.name).toBe('ses');
  });

  it.each(['SES_REGION', 'SES_FROM', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const)(
    '%s が欠けていれば null（設定漏れのまま送ろうとしない）',
    (key) => {
      expect(mailerFromEnv({ ...full, [key]: undefined })).toBeNull();
      expect(mailerFromEnv({ ...full, [key]: '' })).toBeNull();
    },
  );

  it.each(['Tokyo', 'ap-northeast-1.evil.example', 'ap-northeast-1/x'])(
    'リージョンの形が不正なら null（%s。送り先のホスト名に入るため）',
    (region) => {
      expect(mailerFromEnv({ ...full, SES_REGION: region })).toBeNull();
    },
  );

  it('差し替えた fetch で送る', async () => {
    const { fetchFn } = capture();
    await mailerFromEnv(full, fetchFn)?.sendLoginLink('taro@example.com', LINK);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
