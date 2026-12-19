import { authConfig } from '../config/auth';
import disposableList from './data/disposable-domains.txt';

// 実用上のアドレスだけを受け付ける（引用符つきのローカル部や IP リテラルは扱わない）
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** 検証して小文字にそろえたメールアドレスを返す。不正なら null */
export const parseEmail = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > authConfig.emailMaxLength) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local) || !DOMAIN.test(domain)) return null;
  return email;
};

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/**
 * 無償配布の重複判定に使うキー。同じ受信箱に届く別名をまとめる（ログインには使わない）。
 * - `+` 以降を除く（多くのプロバイダでサブアドレスとして同じ受信箱に届く）
 * - Gmail はローカル部のドットを無視するので、ドットも除き、googlemail.com を gmail.com にそろえる
 */
export const grantKey = (email: string): string => {
  const at = email.lastIndexOf('@');
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
};

const disposableDomains = new Set(
  disposableList
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')),
);

/** 使い捨てメールのドメイン（そのサブドメインを含む）なら true */
export const isDisposableEmail = (email: string): boolean => {
  const labels = email.slice(email.lastIndexOf('@') + 1).split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (disposableDomains.has(labels.slice(i).join('.'))) return true;
  }
  return false;
};
