// Node 側で動くレポーター。テスト（workerd の中）が console に出した結果を、伏せた資料と対応表に分けて保存する
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Reporter } from 'vitest/node';

const PREFIX = 'COMPARE_RESULT ';
const OUT_DIR = 'redteam-results/compare';

export default class CompareReporter implements Reporter {
  private lines: string[] = [];

  onUserConsoleLog(log: { content: string }) {
    this.lines.push(...log.content.split('\n').filter((l) => l.startsWith(PREFIX)));
  }

  onTestRunEnd() {
    for (const line of this.lines) {
      const { markdown, ...rest } = JSON.parse(line.slice(PREFIX.length)) as {
        mode: string;
        markdown: string;
        costMicroUsd: number;
        stoppedByCap: boolean;
      };
      mkdirSync(OUT_DIR, { recursive: true });
      const base = `${OUT_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}-${rest.mode}`;
      writeFileSync(`${base}-blind.md`, markdown);
      writeFileSync(`${base}-key.json`, `${JSON.stringify(rest, null, 2)}\n`);
      process.stdout.write(
        [
          '',
          `比較用の資料：${base}-blind.md`,
          `対応表（選び終わるまで開かない）：${base}-key.json`,
          `費用：$${(rest.costMicroUsd / 1e6).toFixed(4)}${rest.stoppedByCap ? '（上限で打ち切り）' : ''}`,
          '',
        ].join('\n'),
      );
    }
  }
}
