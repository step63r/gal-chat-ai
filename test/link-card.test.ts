import { describe, expect, it } from 'vitest';
import chatHtml from '../public/chat.html?raw';
import indexHtml from '../public/index.html?raw';
import loginHtml from '../public/login.html?raw';
import wrangler from '../wrangler.jsonc?raw';

const images = Object.keys(import.meta.glob('../public/*.jpg', { query: '?raw', import: 'default', eager: true }));

// 本番のオリジンは、公開の設定と食い違わないように wrangler.jsonc から読む
const origin = /"APP_ORIGIN":\s*"(https:\/\/[^"]+)"/.exec(wrangler)?.[1];

const content = (html: string, key: string) =>
  new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html)?.[1];

describe('SNS のリンクカード', () => {
  it.each([
    ['index.html', indexHtml],
    ['chat.html', chatHtml],
    ['login.html', loginHtml],
  ])('%s が、本番の URL の絶対指定でカードを出す', (_, html) => {
    expect(origin).toBeDefined();
    expect(content(html, 'og:url')).toBe(`${origin}/`);
    expect(content(html, 'og:image')).toBe(`${origin}/ogp.jpg`);
    expect(content(html, 'twitter:card')).toBe('summary_large_image');
    for (const key of ['description', 'og:title', 'og:description', 'og:image:alt']) {
      expect(content(html, key), key).toBeTruthy();
    }
    // AI であることは、カードだけを見ても分かるようにする
    expect(content(html, 'og:description')).toContain('AI');
  });

  it('カードの画像を配信している', () => {
    expect(images).toContain('../public/ogp.jpg');
  });
});
