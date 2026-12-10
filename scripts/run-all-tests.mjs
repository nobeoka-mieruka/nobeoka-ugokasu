// package.json の test:* をすべて順に実行し、結果をまとめる（2026-12-10）。
// 一部のテストはビルド済みファイル（dist）を検査するため、npm test はビルドの後にこれを実行する。
// 1件でも失敗すれば終了コード 1（どれも省略・無効化しない）。
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const scripts = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts ?? {})
  .filter((name) => name.startsWith("test:"))
  .sort();
if (scripts.length === 0) {
  console.error("test:* のスクリプトが見つかりません");
  process.exit(1);
}

const results = [];
for (const name of scripts) {
  const started = Date.now();
  const r = spawnSync("npm", ["run", "--silent", name], { stdio: "inherit", shell: process.platform === "win32" });
  results.push({ name, ok: r.status === 0, seconds: ((Date.now() - started) / 1000).toFixed(1) });
}

console.log("\n=== テストの結果 ===");
for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.name}（${r.seconds} 秒）`);
const failed = results.filter((r) => !r.ok);
console.log(`合計 ${results.length} 件・合格 ${results.length - failed.length} 件・失敗 ${failed.length} 件`);
process.exit(failed.length ? 1 : 0);
