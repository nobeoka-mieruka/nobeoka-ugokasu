// Windows（Smart App Control 有効）で開発するための準備スクリプト。
//
// Astro 7 は Rust 製のネイティブモジュール（.node）を使う。Smart App Control（SAC）は
// 署名・評判の無いネイティブモジュールの読み込みを止めるため、Windows ではビルド・開発サーバーが
// 「Cannot find native binding」で失敗することがある（2026-12 時点では @astrojs/compiler-binding のみ）。
//
// これらのパッケージ（napi-rs 製）は、ネイティブ版を読み込めないと同じ版の WebAssembly 版
// （<パッケージ>-wasm32-wasi）へ自動で切り替える仕組みを持っている。このスクリプトは、
// 読み込めないパッケージについてだけ WebAssembly 版を node_modules へ追加する。
//
// - SAC・Defender などのセキュリティ設定は一切変更しない
// - package.json・package-lock.json は変更しない（npm install --no-save）
// - Windows 以外（CI・Cloudflare Pages）では何もしない
// - npm ci / npm install のたびに WebAssembly 版は消えるため、その後にもう一度実行する必要がある。
//   実行し忘れを防ぐため、次の3か所から自動で呼ばれる（package.json）。
//     postinstall（npm ci・npm install の直後。失敗しても install 自体は止めない：--postinstall）
//     predev・prebuild（dev・build の直前。読み込めないままなら、分かる説明を出して止める）
//   読み込めるときは1秒ほどで終わる。
//
// 使い方：手動で実行するときは、リポジトリの最上位フォルダで `npm run setup:windows`
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const postinstall = process.argv.includes("--postinstall");

if (process.platform !== "win32") {
  if (!postinstall) console.log("[setup-windows-sac] Windows 以外のため何もしません。");
  process.exit(0);
}

// このスクリプトの中の npm install から、もう一度 postinstall が呼ばれたときは何もしない（入れ子の防止）
if (process.env.SETUP_WINDOWS_SAC_RUNNING === "1") process.exit(0);

// napi-rs 製で、Astro のビルド・開発サーバーが読み込むネイティブモジュール
const targets = [
  { pkg: "@astrojs/compiler-binding", wasi: "@astrojs/compiler-binding-wasm32-wasi" },
  { pkg: "rolldown", wasi: "@rolldown/binding-wasm32-wasi" },
  { pkg: "satteri", wasi: "@bruits/satteri-wasm32-wasi" },
];

function version(pkg) {
  try {
    return JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, "utf8")).version;
  } catch {
    return null;
  }
}

// 別プロセスで読み込みを試す（読み込みに失敗しても、このスクリプト自体は止めない）
function canLoad(pkg) {
  const r = spawnSync(process.execPath, ["--no-warnings", "-e", `import(${JSON.stringify(pkg)}).then(() => process.exit(0), () => process.exit(1))`], {
    stdio: "ignore",
  });
  return r.status === 0;
}

let failed = false;
for (const { pkg, wasi } of targets) {
  const v = version(pkg);
  if (!v) {
    console.log(`[setup-windows-sac] ${pkg} が見つかりません。先に npm ci を実行してください。`);
    failed = true;
    continue;
  }
  if (canLoad(pkg)) {
    const usingWasi = existsSync(`node_modules/${wasi}/package.json`);
    console.log(`[setup-windows-sac] ${pkg}@${v}：読み込めます${usingWasi ? "（WebAssembly 版を追加済み）" : "（対応不要）"}`);
    continue;
  }
  console.log(`[setup-windows-sac] ${pkg}@${v}：読み込めないため ${wasi}@${v} を追加します`);
  // wasm32-wasi 版は cpu: wasm32 と宣言されているため、--force で CPU の確認だけを外す。
  // --no-save なので package.json・package-lock.json は変わらない。
  const r = spawnSync("npm", ["install", "--no-save", "--force", "--no-audit", "--no-fund", `${wasi}@${v}`], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, SETUP_WINDOWS_SAC_RUNNING: "1" },
  });
  if (r.status !== 0 || !canLoad(pkg)) {
    console.error(`[setup-windows-sac] ${pkg} を読み込めませんでした。README の「Windows（Smart App Control 有効）での開発」を確認してください。`);
    failed = true;
  } else {
    console.log(`[setup-windows-sac] ${pkg}：WebAssembly 版で読み込めました`);
  }
}

if (failed && postinstall) {
  // install 自体は止めない。dev・build の直前（predev・prebuild）にもう一度試し、だめならそこで止まる
  console.warn("[setup-windows-sac] 準備が終わっていません。npm run setup:windows をもう一度実行してください。");
  process.exit(0);
}
process.exit(failed ? 1 : 0);
