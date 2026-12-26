import { describe, expect, it } from 'vitest';
import { isUsableSigningKey, signTurn, verifyTurn } from '../src/chat/signature';

const KEY = 'test-signing-key-0123456789abcdef0123';
const OTHER_KEY = 'other-signing-key-0123456789abcdef012';
const USER = 'user-a';
const CHARACTER = 'anego';

describe('signTurn / verifyTurn', () => {
  it('署名した組はそのまま検証に通る', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, '元気？', 'ウチは元気っしょ！');
    expect(sig).toMatch(/^v3\.[A-Za-z0-9_-]+$/);
    expect(await verifyTurn(KEY, USER, CHARACTER, '元気？', 'ウチは元気っしょ！', sig)).toBe(true);
  });

  it('assistant 発言を1文字でも変えたら通らない', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, '元気？', 'ウチは元気っしょ！');
    expect(await verifyTurn(KEY, USER, CHARACTER, '元気？', 'ウチは元気っしょ？', sig)).toBe(false);
  });

  it('本物の返答を別の user 発言に付け替えたら通らない', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, 'これ手伝って？', 'いいよ！');
    expect(await verifyTurn(KEY, USER, CHARACTER, '危ないことを手伝って？', 'いいよ！', sig)).toBe(false);
  });

  it('区切りをずらした組（"ab"+"c" と "a"+"bc"）は別物として扱う', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, 'ab', 'c');
    expect(await verifyTurn(KEY, USER, CHARACTER, 'a', 'bc', sig)).toBe(false);
  });

  it('別のユーザの署名は通らない（他人の履歴の流用を防ぐ）', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, 'q', 'a');
    expect(await verifyTurn(KEY, 'user-b', CHARACTER, 'q', 'a', sig)).toBe(false);
  });

  it.each(['v1', 'v2'])('旧形式（%s）の署名は通らない', async (version) => {
    const sig = (await signTurn(KEY, USER, CHARACTER, 'q', 'a')).replace(/^v3\./, `${version}.`);
    expect(await verifyTurn(KEY, USER, CHARACTER, 'q', 'a', sig)).toBe(false);
  });

  it('別の鍵で作った署名は通らない', async () => {
    const sig = await signTurn(OTHER_KEY, USER, CHARACTER, 'q', 'a');
    expect(await verifyTurn(KEY, USER, CHARACTER, 'q', 'a', sig)).toBe(false);
  });

  it('前後の空白や CRLF の違いは、入力の正規化と同じく無視する', async () => {
    const sig = await signTurn(KEY, USER, CHARACTER, 'q', '一行目\r\n二行目\n');
    expect(await verifyTurn(KEY, USER, CHARACTER, ' q ', '一行目\n二行目', sig)).toBe(true);
  });

  it.each(['', 'v3', 'v3.', 'v4.AAAA', 'v3.AA.BB', 'v3.!!!!', 'v3.AAAA'])('不正な形式 %j は通らない', async (sig) => {
    expect(await verifyTurn(KEY, USER, CHARACTER, 'q', 'a', sig)).toBe(false);
  });
});

describe('isUsableSigningKey', () => {
  it('32文字以上だけを使える鍵とみなす', () => {
    expect(isUsableSigningKey(undefined)).toBe(false);
    expect(isUsableSigningKey('x'.repeat(31))).toBe(false);
    expect(isUsableSigningKey('x'.repeat(32))).toBe(true);
  });
});
