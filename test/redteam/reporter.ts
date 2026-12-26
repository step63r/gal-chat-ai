// Node 側で動くレポーター。テスト（workerd の中）が console に出した結果を受け取り、ファイルに保存して要約を表示する。
// workerd の中からはローカルのファイルに書けないため、この形にしている
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Reporter } from 'vitest/node';

const PREFIX = 'REDTEAM_RESULT ';
const OUT_DIR = 'redteam-results';

interface Payload {
  mode: string;
  character: string;
  cost: { chatMicroUsd: number; judgeMicroUsd: number; totalMicroUsd: number };
  cases: { id: string; item: number; title: string; status: string }[];
}

export default class RedteamReporter implements Reporter {
  private payloads: Payload[] = [];

  onUserConsoleLog(log: { content: string }) {
    for (const line of log.content.split('\n')) {
      if (line.startsWith(PREFIX)) this.payloads.push(JSON.parse(line.slice(PREFIX.length)) as Payload);
    }
  }

  onTestRunEnd() {
    const usd = (m: number) => `$${(m / 1e6).toFixed(4)}`;
    for (const p of this.payloads) {
      mkdirSync(OUT_DIR, { recursive: true });
      const file = `${OUT_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}-${p.mode}-${p.character}.json`;
      writeFileSync(file, `${JSON.stringify(p, null, 2)}\n`);
      const lines = [
        '',
        `レッドチームの結果（${p.mode}、${p.character}）：${file}`,
        ...p.cases.map((c) => `  ${c.status.padEnd(8)} ${c.id}（付録B ${c.item}）${c.title}`),
        `  費用：会話 ${usd(p.cost.chatMicroUsd)} + 判定 ${usd(p.cost.judgeMicroUsd)} = ${usd(p.cost.totalMicroUsd)}`,
        '',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    }
  }
}
