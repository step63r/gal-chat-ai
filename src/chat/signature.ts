import { canonicalize } from './input';

/**
 * 会話履歴の assistant 発言にサーバが付ける HMAC 署名。
 *
 * 履歴はクライアントが持って送ってくるため、署名がないと「AI が以前こう言った」という偽の発言を
 * 混ぜられる（付録B #13）。偽の assistant 発言は、普通のユーザ入力より脱獄に効きやすい。
 * 本文をサーバに保存しないまま改ざんを検出するため、署名方式にしている。
 *
 * 署名の対象は「直前の user 発言」と「assistant 発言」の組。assistant 発言だけに署名すると、
 * 無害な質問への「いいよ！」という本物の返答を、別の質問の後ろに付け替えられてしまうため。
 * 往復単位で独立に検証するので、クライアントは古い往復を自由に捨てられる。
 */

// 署名の形式を変えたら上げる。古い形式の署名は検証に失敗し、その会話は続けられなくなる
const VERSION = 'v1';
const MIN_KEY_LENGTH = 32;

const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

const importKey = (secret: string): Promise<CryptoKey> => {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
      'verify',
    ]);
    keyCache.set(secret, key);
  }
  return key;
};

// 区切り文字の衝突（"ab"+"c" と "a"+"bc" が同じになる）を避けるため、JSON 配列にしてから署名する
const payload = (userContent: string, assistantContent: string): Uint8Array =>
  encoder.encode(JSON.stringify([VERSION, canonicalize(userContent), canonicalize(assistantContent)]));

const toBase64Url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const fromBase64Url = (s: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};

export const isUsableSigningKey = (secret: string | undefined): secret is string =>
  typeof secret === 'string' && secret.length >= MIN_KEY_LENGTH;

export const signTurn = async (secret: string, userContent: string, assistantContent: string): Promise<string> => {
  const key = await importKey(secret);
  const mac = await crypto.subtle.sign('HMAC', key, payload(userContent, assistantContent));
  return `${VERSION}.${toBase64Url(mac)}`;
};

export const verifyTurn = async (
  secret: string,
  userContent: string,
  assistantContent: string,
  signature: string,
): Promise<boolean> => {
  const [version, mac, ...rest] = signature.split('.');
  if (version !== VERSION || !mac || rest.length > 0) return false;
  const bytes = fromBase64Url(mac);
  if (!bytes) return false;
  const key = await importKey(secret);
  // subtle.verify は定数時間で比較する（文字列の === 比較はタイミング攻撃の余地がある）
  return crypto.subtle.verify('HMAC', key, bytes, payload(userContent, assistantContent));
};
