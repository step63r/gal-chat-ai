// 使い捨てメールのドメイン一覧を取り込む（更新する）スクリプト。
// 出典: https://github.com/disposable-email-domains/disposable-email-domains （CC0 1.0）
//
// 使い方（PowerShell）:
//   node scripts/update-disposable-domains.mjs <コミットSHA>
// 取り込むコミットを明示して、どの版を使っているかを出力ファイルに記録する。

import { writeFile } from 'node:fs/promises';

const sha = process.argv[2];
if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
  console.error('usage: node scripts/update-disposable-domains.mjs <40桁のコミットSHA>');
  process.exit(1);
}

const url = `https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/${sha}/disposable_email_blocklist.conf`;
const res = await fetch(url);
if (!res.ok) {
  console.error(`download failed: HTTP ${res.status}`);
  process.exit(1);
}

const domains = (await res.text())
  .split('\n')
  .map((l) => l.trim().toLowerCase())
  .filter((l) => l && !l.startsWith('#'));

// 想定外の内容（HTML のエラーページなど）を取り込まないよう、形式を検証する
const invalid = domains.filter((d) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
if (invalid.length > 0 || domains.length < 1000) {
  console.error(`unexpected content: ${domains.length} lines, ${invalid.length} invalid (e.g. ${invalid.slice(0, 3)})`);
  process.exit(1);
}

const header = [
  '# 使い捨てメールのドメイン一覧（自動生成。直接編集しない）',
  '# source: https://github.com/disposable-email-domains/disposable-email-domains',
  `# commit: ${sha}`,
  '# license: CC0 1.0 Universal',
  '# update: node scripts/update-disposable-domains.mjs <commit sha>',
];
const out = new URL('../src/auth/data/disposable-domains.txt', import.meta.url);
await writeFile(out, `${[...header, ...[...new Set(domains)].sort()].join('\n')}\n`);
console.log(`wrote ${domains.length} domains from ${sha}`);
