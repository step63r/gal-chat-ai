import { describe, expect, it } from 'vitest';

// すべてのページのヘッダにメニューがあること。ページを足したときの付け忘れを防ぐ
const pages = import.meta.glob('../public/**/*.html', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

describe('ヘッダのメニュー', () => {
  it('ページを読み込めている', () => {
    expect(Object.keys(pages).length).toBeGreaterThan(1);
  });

  it.each(Object.entries(pages))('%s にメニューがある', (_path, html) => {
    expect(html).toContain('class="app-header"');
    // 会話画面は HTML に直接書き、ほかのページは menu.js が組み立てる。両方あるとボタンが二重になる
    const inline = html.includes('id="menu-button"');
    const script = html.includes('<script src="/js/menu.js" defer></script>');
    expect(inline).not.toBe(script);
  });
});
