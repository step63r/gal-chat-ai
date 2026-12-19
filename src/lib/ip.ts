const encoder = new TextEncoder();
const MIN_KEY_LENGTH = 32;
const MAX_IP_LENGTH = 64;

/** IP が取れなかったときの値。全員が同じ枠に入るので、上限が厳しい側に倒れる */
export const UNKNOWN_IP = 'unknown';

export const isUsableIpHashKey = (key: string | undefined): key is string =>
  typeof key === 'string' && key.length >= MIN_KEY_LENGTH;

/**
 * Cloudflare が付ける接続元 IP を返す。
 * X-Forwarded-For などクライアントが自由に書けるヘッダは見ない。
 */
export const clientIp = (req: Request): string => {
  const ip = req.headers.get('cf-connecting-ip')?.trim();
  if (!ip || ip.length > MAX_IP_LENGTH) {
    console.warn(JSON.stringify({ event: 'client_ip_unknown' }));
    return UNKNOWN_IP;
  }
  return ip;
};

const parseIpv4 = (s: string): number[] | null => {
  const parts = s.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const bytes = parts.map(Number);
  return bytes.every((b) => b <= 255) ? bytes : null;
};

const parseIpv6 = (s: string): number[] | null => {
  let addr = s.toLowerCase().split('%')[0] ?? '';
  const tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4?.[1]) {
    const b = parseIpv4(v4[1]);
    if (!b) return null;
    tail.push(((b[0] as number) << 8) | (b[1] as number), ((b[2] as number) << 8) | (b[3] as number));
    addr = addr.slice(0, -v4[1].length);
    if (addr.endsWith(':') && !addr.endsWith('::')) addr = addr.slice(0, -1);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const toGroups = (h: string | undefined) => (h ? h.split(':') : []);
  const head = toGroups(halves[0]);
  const rest = toGroups(halves[1]);
  if (![...head, ...rest].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  const zeros = Array<number>(8 - known).fill(0);
  return [...head.map((g) => parseInt(g, 16)), ...zeros, ...rest.map((g) => parseInt(g, 16)), ...tail];
};

/**
 * 上限を数える単位にそろえる。IPv6 は1契約に /64 以上が割り当てられることが多く、
 * アドレス単位だと下位64ビットを替えるだけで上限を回避できるため、/64 にまとめる。
 * IPv4 射影アドレス（::ffff:a.b.c.d）は IPv4 として扱う。
 */
export const normalizeIp = (ip: string): string => {
  const v4 = parseIpv4(ip);
  if (v4) return v4.join('.');
  const v6 = parseIpv6(ip);
  if (v6) {
    if (v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff) {
      return [(v6[6] as number) >> 8, (v6[6] as number) & 255, (v6[7] as number) >> 8, (v6[7] as number) & 255].join('.');
    }
    return `${v6
      .slice(0, 4)
      .map((g) => g.toString(16))
      .join(':')}::/64`;
  }
  return ip.toLowerCase();
};

/**
 * 保存・比較用の IP のハッシュ。生の IP は保存しない。
 * 鍵なしのハッシュだと、IPv4 は全数（約43億）を試せば元に戻せるので、鍵つき（HMAC）にする。
 */
export const ipHash = async (key: string, ip: string): Promise<string> => {
  const cryptoKey = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(normalizeIp(ip)));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
};
