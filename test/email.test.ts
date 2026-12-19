import { describe, expect, it } from 'vitest';
import { grantKey, isDisposableEmail, parseEmail } from '../src/auth/email';
import { mailerFromEnv } from '../src/auth/mailer';

describe('parseEmail', () => {
  it.each([
    ['taro@example.com', 'taro@example.com'],
    ['  Taro.Yamada+chat@Example.CO.JP ', 'taro.yamada+chat@example.co.jp'],
    ["o'brien@example.org", "o'brien@example.org"],
  ])('%j は %j として受け付ける', (raw, expected) => {
    expect(parseEmail(raw)).toBe(expected);
  });

  it.each([
    ['空', ''],
    ['文字列でない', 123],
    ['@ なし', 'taro.example.com'],
    ['ローカル部なし', '@example.com'],
    ['TLD なし', 'taro@localhost'],
    ['連続ドット', 'ta..ro@example.com'],
    ['先頭ドット', '.taro@example.com'],
    ['空白入り', 'ta ro@example.com'],
    ['改行入り', 'taro@example.com\nbcc:x@example.com'],
    ['引用符つき', '"taro"@example.com'],
    ['ローカル部が65文字', `${'a'.repeat(65)}@example.com`],
    ['全体が255文字', `${'a'.repeat(64)}@${'b'.repeat(186)}.com`],
  ])('%s は拒否', (_, raw) => {
    expect(parseEmail(raw)).toBeNull();
  });
});

describe('grantKey', () => {
  it.each([
    ['taro+chat@example.com', 'taro@example.com'],
    ['t.a.r.o@gmail.com', 'taro@gmail.com'],
    ['t.a.r.o+x@googlemail.com', 'taro@gmail.com'],
    ['t.a.r.o@example.com', 't.a.r.o@example.com'],
  ])('%s の配布キーは %s', (email, key) => {
    expect(grantKey(email)).toBe(key);
  });
});

describe('isDisposableEmail', () => {
  it('一覧にあるドメインとそのサブドメインを使い捨てとみなす', () => {
    expect(isDisposableEmail('x@0-mail.com')).toBe(true);
    expect(isDisposableEmail('x@sub.0-mail.com')).toBe(true);
  });

  it('一般的なドメインは使い捨てとみなさない', () => {
    for (const d of ['gmail.com', 'outlook.com', 'icloud.com', 'yahoo.co.jp', 'docomo.ne.jp', 'example.com']) {
      expect(isDisposableEmail(`x@${d}`)).toBe(false);
    }
  });

  it('TLD だけ一致しても使い捨てとみなさない', () => {
    expect(isDisposableEmail('x@mail.com.example')).toBe(false);
  });
});

describe('mailerFromEnv', () => {
  it('log は APP_ORIGIN がローカルのときだけ使える（本番でトークンをログに出さないため）', () => {
    expect(mailerFromEnv({ MAILER: 'log', APP_ORIGIN: 'http://localhost:8787' })?.name).toBe('log');
    expect(mailerFromEnv({ MAILER: 'log', APP_ORIGIN: 'http://127.0.0.1:8787' })?.name).toBe('log');
    expect(mailerFromEnv({ MAILER: 'log', APP_ORIGIN: 'https://example.com' })).toBeNull();
    expect(mailerFromEnv({ MAILER: 'log', APP_ORIGIN: 'http://localhost.example.com' })).toBeNull();
    expect(mailerFromEnv({ MAILER: 'log' })).toBeNull();
  });

  it('未知の MAILER は null', () => {
    expect(mailerFromEnv({ MAILER: 'smtp', APP_ORIGIN: 'http://localhost:8787' })).toBeNull();
  });
});
