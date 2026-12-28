import { describe, expect, it } from 'vitest';
import loginScript from '../web/pages/login.ts?raw';
import wranglerConfig from '../wrangler.jsonc?raw';

// 案内に差出人を直接書いているので、本番の設定を変えたときに、古いアドレスを探させ続けるのを防ぐ
describe('ログインリンクの送信後の案内', () => {
  it('差出人のアドレスが、本番の SES_FROM と一致する', () => {
    const froms = [...wranglerConfig.matchAll(/"SES_FROM":\s*"[^"<]*<([^>]+)>"/g)].map((m) => m[1]);
    expect(froms).toHaveLength(1);
    expect(loginScript).toContain(`差出人は ${froms[0]} です`);
  });
});
