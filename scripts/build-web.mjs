// 画面の TypeScript（web/pages/*.ts）を、ページごとに1つの JS にまとめて public/js/ に出す。
// wrangler.jsonc の build.command から、wrangler dev / deploy のたびに呼ばれる
import { readdirSync } from 'node:fs';
import { build } from 'esbuild';

const pagesDir = 'web/pages';
const entryPoints = readdirSync(pagesDir)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => `${pagesDir}/${f}`);

await build({
  entryPoints,
  outdir: 'public/js',
  bundle: true,
  // ページのスクリプト同士で名前がぶつからないよう、それぞれを関数の中に閉じ込める
  format: 'iife',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  logLevel: 'info',
});
