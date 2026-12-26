import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { supportCategoryLabels, supportConfig } from '../src/config/support';

describe('相談窓口の設定', () => {
  const contacts = supportConfig.contacts;

  it('どのカテゴリにも、窓口が1つ以上ある', () => {
    for (const category of Object.keys(supportCategoryLabels)) {
      expect(contacts.some((c) => c.category === category)).toBe(true);
    }
  });

  it('確認に使ったページは、国の機関（go.jp）か、窓口を運営する公的法人の公式サイトだけ', () => {
    // 法テラス（日本司法支援センター）の公式サイトは or.jp。金融庁の多重債務のページでも相談先として挙げられている
    const officialNonGoJp = new Set(['www.houterasu.or.jp']);
    for (const c of contacts) {
      const host = new URL(c.source).hostname;
      expect(host.endsWith('.go.jp') || officialNonGoJp.has(host)).toBe(true);
    }
  });

  it('URL として読め、電話番号は数字・ハイフン・# だけ', () => {
    for (const c of contacts) {
      expect(['http:', 'https:']).toContain(new URL(c.url).protocol);
      if ('phone' in c) expect(c.phone).toMatch(/^#?\d[\d-]*$/);
    }
  });

  it('同じ窓口を重複して載せていない', () => {
    expect(new Set(contacts.map((c) => c.name)).size).toBe(contacts.length);
  });
  it('命に関わる緊急の 119 と 110 を、分類の先頭に載せる（総務省消防庁と警察庁の案内で確認）', () => {
    expect(Object.keys(supportCategoryLabels)[0]).toBe('emergency');
    const emergency = contacts.filter((c) => c.category === 'emergency');
    expect(emergency).toEqual([
      expect.objectContaining({ phone: '119', source: 'https://www.fdma.go.jp/publication/materials/post11.html' }),
      expect.objectContaining({ phone: '110', source: 'https://www.npa.go.jp/goiken_index.html' }),
    ]);
  });
});

describe('GET /api/support', () => {
  it('ログインなしで、窓口の一覧を返す（確認用の source は返さない）', async () => {
    const res = await createApp().request('/api/support', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { checkedAt: string; categories: object; contacts: Record<string, unknown>[] };
    expect(body.checkedAt).toBe(supportConfig.checkedAt);
    expect(body.categories).toEqual(supportCategoryLabels);
    expect(body.contacts).toHaveLength(supportConfig.contacts.length);
    expect(body.contacts.every((c) => !('source' in c))).toBe(true);
    expect(body.contacts.find((c) => c.name === '#いのちSOS')).toMatchObject({ phone: '0120-061-338' });
  });
});
