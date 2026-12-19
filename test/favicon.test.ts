import { describe, expect, it } from 'vitest';
import faviconSvg from '../public/favicon.svg?raw';

const pages = import.meta.glob('../public/**/*.html', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

describe('favicon', () => {
  it('ページが見つかっている（glob の指定が壊れていない）', () => {
    expect(Object.keys(pages).length).toBeGreaterThanOrEqual(11);
  });

  it.each(Object.entries(pages))('%s が favicon と apple-touch-icon を読み込む', (_, html) => {
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32">');
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
  });

  it('SVG に、スクリプトや外部の参照を含めない（CSP は img-src self のみ）', () => {
    expect(faviconSvg).not.toMatch(/<script|href=|xlink:|url\(/i);
  });
});
