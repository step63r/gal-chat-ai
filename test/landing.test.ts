import { describe, expect, it } from 'vitest';
import indexHtml from '../public/index.html?raw';
import { billingConfig } from '../src/config/billing';
import { CHARACTER_IDS, characters } from '../src/config/characters';
import { creditConfig } from '../src/config/credits';

const pages = import.meta.glob('../public/**/*.html', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;
const scripts = import.meta.glob('../web/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

// 静的な HTML に値を直接書いているので、設定を変えたときに、古い料金や条件を表示し続けるのを防ぐ
describe('トップの紹介ページ', () => {
  it('料金・無償配布・消費量・有効期限が、設定と一致する', () => {
    const shown = [...indexHtml.matchAll(/(\d+)クレジット (\d+)円/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(shown).toEqual(Object.values(billingConfig.packs).map((p) => [p.credits, p.amount]));
    expect(indexHtml).toContain(`${creditConfig.signupGrant}クレジット 無料`);
    expect(indexHtml).toContain(`${creditConfig.costPerChat}クレジットを使います`);
    expect(indexHtml).toContain(`${creditConfig.lotValidityMonths}か月後の同じ日付の前日まで`);
  });

  it.each(CHARACTER_IDS)('%s の名前と役割と説明が、設定と一致する', (id) => {
    expect(indexHtml).toContain(`<h3>${characters[id].name} <span class="lp-role">${characters[id].role}</span></h3>`);
    expect(indexHtml).toContain(`<p>${characters[id].description}</p>`);
  });

  it('相手が AI であること、対象年齢、無償配布の条件を書いている', () => {
    expect(indexHtml).toContain('会話の相手は AI です。18歳以上の方が利用できます。');
    expect(indexHtml).toContain('配布されない場合があります');
  });

  it('登録、会話、相談窓口に行ける', () => {
    for (const path of ['/login', '/chat', '/support']) expect(indexHtml).toContain(`href="${path}"`);
  });
});

describe('会話画面へのリンク', () => {
  it('トップを、会話画面の古い URL（/?character=）として使っていない', () => {
    const files = Object.entries({ ...pages, ...scripts });
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter(([, text]) => text.includes('/?character=')).map(([path]) => path)).toEqual([]);
  });

  it('ログインのあとは、会話画面に移る', () => {
    expect(scripts['../web/pages/verify.ts']).toContain("location.replace('/chat')");
  });
});
