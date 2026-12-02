// サイトの状態（執行部ポータル /staff/status/）のサーバー側処理です。
//
// 3つの情報源をまとめて「正常・要確認・失敗」で表示します。
//  1. 定期チェック（.github/workflows/site-monitor.yml → POST /api/admin/site-health）の結果
//     … 本番デプロイの反映、自動処理（GitHub Actions）の失敗、RSSとお知らせ一覧の一致など。
//       D1の site_health_checks に、チェックごとの最新状態を保存する。
//       GitHubの定期実行は大きく遅れることがあるため、画面には「いつの定期チェックの結果か」を必ず添える。
//  2. SNSの同期（約3分ごと。/api/admin/sync-social-posts と「今すぐ同期」）のたびの記録
//     … SNSの取得の失敗・復旧と、同期の停止・再開（recordSnsHealthAfterSync）。GitHub Actionsに頼らず記録が残る。
//  3. 表示のたびに読む情報 … 公開中のビルド（/build-version.json）、SNSの公開中HTMLの照合、お知らせの更新日時・確認待ち件数（D1）、
//     SNS取得の記録（KV。Meta APIは呼ばない）。
//
// 異常になったとき・異常から戻ったとき（復旧）だけ staff_audit_log に記録し、「異常と復旧の記録」として表示する。
// 秘密キー・アクセストークン・SNS側のエラー文は保存も表示もしない。

import { auditStatement, AUDIT_SCHEMA_SQL, nowSeconds } from "./auditLog";
import type { AssetsEnv, SocialSyncEnv } from "./env";
import { readSnsStatus, type SnsStatus } from "./snsAdmin";
import { ensureNewsSchema } from "./newsItems";

export type HealthState = "ok" | "warning" | "error";

/**
 * 記録するチェックの種類
 *   sns_fetch … SNSの取得（失敗・トークン切れ）。SNSの同期のたびと、定期チェックの両方から記録する
 *   sns_sync  … SNSの定期同期（Cloudflare Worker、約3分ごと）が止まっていないか
 */
export const MONITOR_CHECKS = ["deploy", "site_update", "rss", "sns_build", "dialogue_form", "sns_fetch", "sns_sync"] as const;
export type MonitorCheckKey = (typeof MONITOR_CHECKS)[number];

/**
 * 定期チェック（GitHub Actions、1時間ごとの予定）の遅れの扱い。
 * GitHubの定期実行は混雑時に大きく遅れる（実績で10〜20時間空くことがある）ため、
 * 3時間を過ぎたら「遅れている」と書き添え、24時間を過ぎたら「要確認」にする。
 * SNSの状態と公開中のビルドは表示のたびに確認しているため、定期チェックが遅れても最新の状態を確認できる。
 */
export const MONITOR_DELAYED_SECONDS = 3 * 60 * 60;
export const MONITOR_STALE_SECONDS = 24 * 60 * 60;
/** SNSの定期取得（約3分ごと）がこれより長く動いていなければ「要確認」 */
export const SNS_SYNC_STALE_SECONDS = 15 * 60;
/** SNSの定期取得がこれより長く動いていなければ「失敗」 */
export const SNS_SYNC_DOWN_SECONDS = 60 * 60;
/** 公開中のHTMLのSNS投稿の判定（scripts/social-rebuild.mjs の MIN_REBUILD_INTERVAL_MINUTES・STALE_HTML_MINUTES と同じ値。テストで一致を確認） */
export const SNS_REBUILD_INTERVAL_MINUTES = 20;
export const SNS_STALE_HTML_MINUTES = 60;
export const MONITOR_ACTOR = "system:site-monitor";
/** SNSの同期（定期実行・今すぐ同期）が記録するときの記録者 */
export const SNS_SYNC_ACTOR = "system:social-sync";
const MONITOR_RUN_KEY = "monitor";
const SUMMARY_MAX = 300;

export const SITE_HEALTH_SCHEMA_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS site_health_checks (
  check_key TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  since INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
)`,
  ...AUDIT_SCHEMA_SQL,
];

let schemaReady = new WeakSet<D1Database>();

/** テスト用：スキーマ作成済みの記録を消す */
export function resetSiteHealthSchemaCache(): void {
  schemaReady = new WeakSet();
}

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady.has(db)) return;
  await db.batch(SITE_HEALTH_SCHEMA_SQL.map((sql) => db.prepare(sql)));
  schemaReady.add(db);
}

interface CheckRow {
  check_key: string;
  status: HealthState;
  summary: string;
  since: number;
  checked_at: number;
}

export interface MonitorCheckInput {
  key: MonitorCheckKey;
  status: HealthState;
  summary: string;
}

/** 受け取った内容を検証する（決まった種類・状態だけ。文は短くし、制御文字を除く）。不正なら null */
export function parseMonitorChecks(body: unknown): MonitorCheckInput[] | null {
  if (!body || typeof body !== "object" || !Array.isArray((body as { checks?: unknown }).checks)) return null;
  const checks = (body as { checks: unknown[] }).checks;
  const result: MonitorCheckInput[] = [];
  const seen = new Set<string>();
  for (const raw of checks) {
    if (!raw || typeof raw !== "object") return null;
    const { key, status, summary } = raw as Record<string, unknown>;
    if (typeof key !== "string" || !(MONITOR_CHECKS as readonly string[]).includes(key) || seen.has(key)) return null;
    if (status !== "ok" && status !== "warning" && status !== "error") return null;
    if (typeof summary !== "string") return null;
    seen.add(key);
    result.push({
      key: key as MonitorCheckKey,
      status,
      summary: summary.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, SUMMARY_MAX),
    });
  }
  return result.length > 0 ? result : null;
}

export interface RecordResult {
  /** 書き込んだチェック（状態が変わった・異常が続いている） */
  written: MonitorCheckKey[];
  /** 新たに異常になり、操作ログへ記録したチェック */
  alerted: MonitorCheckKey[];
  /** 異常から正常に戻り、操作ログへ「復旧」を記録したチェック */
  recovered: MonitorCheckKey[];
}

export interface RecordOptions {
  /** 操作ログの記録者（既定：定期チェック） */
  actor?: string;
  /** 定期チェックが動いたことを記録するか（既定 true。SNSの同期から記録するときは false） */
  markMonitorRun?: boolean;
  /** 異常のまま変わらないときも書き込むか（既定 true。約3分ごとに呼ばれるSNSの同期では false にして書き込みを減らす） */
  rewriteUnchangedAbnormal?: boolean;
}

/**
 * チェックの結果を保存する（定期チェック・SNSの同期の両方から使う）。
 * ・正常のまま変わらないチェックは書き込まない
 * ・状態が変わったら since（その状態になった日時）を更新する
 * ・正常から異常（要確認・失敗）になったとき、異常から正常に戻ったとき（復旧）だけ staff_audit_log に記録する（毎回は記録しない）
 */
export async function recordMonitorChecks(
  db: D1Database,
  checks: MonitorCheckInput[],
  now = nowSeconds(),
  options: RecordOptions = {},
): Promise<RecordResult> {
  const { actor = MONITOR_ACTOR, markMonitorRun = true, rewriteUnchangedAbnormal = true } = options;
  await ensureSchema(db);
  const existing = new Map<string, CheckRow>();
  const rows = await db.prepare("SELECT check_key, status, summary, since, checked_at FROM site_health_checks").all<CheckRow>();
  for (const row of rows.results ?? []) existing.set(row.check_key, row);

  const statements: D1PreparedStatement[] = [];
  const written: MonitorCheckKey[] = [];
  const alerted: MonitorCheckKey[] = [];
  const recovered: MonitorCheckKey[] = [];
  for (const check of checks) {
    const before = existing.get(check.key);
    const changed = !before || before.status !== check.status;
    if (!changed && (check.status === "ok" || !rewriteUnchangedAbnormal)) continue;
    const since = changed ? now : before.since;
    statements.push(
      db
        .prepare(
          `INSERT INTO site_health_checks (check_key, status, summary, since, checked_at) VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(check_key) DO UPDATE SET status = excluded.status, summary = excluded.summary, since = excluded.since, checked_at = excluded.checked_at`,
        )
        .bind(check.key, check.status, check.summary, since, now),
    );
    written.push(check.key);
    if (check.status !== "ok" && (before?.status ?? "ok") === "ok") {
      statements.push(auditStatement(db, "site.health", "site_health", check.key, actor, { status: check.status, summary: check.summary }, now));
      alerted.push(check.key);
    } else if (check.status === "ok" && before && before.status !== "ok") {
      // 復旧：どの状態から、いつから続いていた異常が戻ったかを残す
      statements.push(
        auditStatement(
          db,
          "site.health",
          "site_health",
          check.key,
          actor,
          { status: "ok", recoveredFrom: before.status, abnormalSince: before.since, summary: check.summary },
          now,
        ),
      );
      recovered.push(check.key);
    }
  }
  if (markMonitorRun) {
    // 定期チェックが動いていることの記録
    statements.push(
      db
        .prepare(
          `INSERT INTO site_health_checks (check_key, status, summary, since, checked_at) VALUES (?1, 'ok', '', ?2, ?2)
           ON CONFLICT(check_key) DO UPDATE SET checked_at = excluded.checked_at`,
        )
        .bind(MONITOR_RUN_KEY, now),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return { written, alerted, recovered };
}

// ---- SNSの状態（ポータルの表示と、同期のたびの記録で共通に使う） ----

const ERROR_KIND_TEXT: Record<string, string> = {
  token_expired: "トークンの更新が必要",
  permission_denied: "権限の確認が必要",
  rate_limited: "一時的な制限",
  api_error: "取得エラー",
  network_error: "通信エラー",
};
const PLATFORM_LABEL: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", threads: "Threads" };

const formatJst = (iso: string | number) =>
  new Date(typeof iso === "number" ? iso * 1000 : iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });

/**
 * SNSの取得（sns_fetch）と定期同期（sns_sync）の状態を判定する。
 * KVに保存された同期の記録（readSnsStatus）だけを使い、Meta APIは呼ばない。SNS側のエラー文は使わない（種類だけ）。
 */
export function evaluateSnsHealth(sns: SnsStatus | null, now: number): { fetch: MonitorCheckInput; sync: MonitorCheckInput } {
  if (!sns) {
    const unreadable = "SNS取得の記録を読めませんでした。";
    return { fetch: { key: "sns_fetch", status: "warning", summary: unreadable }, sync: { key: "sns_sync", status: "warning", summary: unreadable } };
  }
  const failing = sns.platforms.filter((p) => p.state === "error");
  const fetch: MonitorCheckInput = failing.length
    ? {
        key: "sns_fetch",
        status: "error",
        summary:
          failing.map((p) => `${PLATFORM_LABEL[p.platform]}：${ERROR_KIND_TEXT[p.errorKind ?? "api_error"]}`).join("／") +
          (failing.some((p) => p.errorKind === "token_expired")
            ? "。SNS管理（/staff/sns/）の案内に沿ってトークンを更新してください。"
            : "。SNS管理（/staff/sns/）で詳細を確認してください。"),
      }
    : { key: "sns_fetch", status: "ok", summary: "エラーはありません。" };

  const lastSync = sns.lastCheckedAt;
  const age = lastSync ? now - Math.floor(Date.parse(lastSync) / 1000) : null;
  let sync: MonitorCheckInput;
  if (age === null || !lastSync) {
    sync = { key: "sns_sync", status: "warning", summary: "SNSの定期取得の記録がありません。" };
  } else if (age <= SNS_SYNC_STALE_SECONDS) {
    sync = { key: "sns_sync", status: "ok", summary: "約3分ごとの定期取得を最後に実行した日時です（取得の成否は「SNS取得エラー」を参照）。" };
  } else {
    sync = {
      key: "sns_sync",
      status: age > SNS_SYNC_DOWN_SECONDS ? "error" : "warning",
      summary: `SNSの定期取得が約${Math.round(age / 60)}分実行されていません（最終：${formatJst(lastSync)}）。定期実行Worker（nobeoka-ugokasu-social-cron）を確認してください。`,
    };
  }
  return { fetch, sync };
}

/**
 * SNSの同期（定期実行・今すぐ同期）のたびに呼び、取得の失敗・復旧と、同期の停止・再開を記録する。
 * GitHub Actionsの定期チェックが遅れても、異常の発生と復旧がその場で「サイトの状態」の記録に残る。
 * ・書き込むのは状態が変わったときだけ（異常が続いている間も毎回は書かない）
 * ・前回の同期から SNS_SYNC_STALE_SECONDS より長く空いていた場合は、同期が止まっていたことを「再開時に分かった停止」として残す
 *   （止まっている間は同期自体が動かないため、その場では記録できない。止まっている最中は定期チェックとポータルの表示で分かる）
 * 失敗しても同期の結果には影響させないよう、呼び出し側で例外を受け止めること。
 */
export async function recordSnsHealthAfterSync(
  env: SocialSyncEnv,
  db: D1Database,
  sync: { previousCheckedAt: string | null; checkedAt: string },
  now = nowSeconds(),
): Promise<RecordResult> {
  const sns = await readSnsStatus(env, db);
  const { fetch } = evaluateSnsHealth(sns, now);
  const checkedAt = Math.floor(Date.parse(sync.checkedAt) / 1000);
  const previous = sync.previousCheckedAt ? Math.floor(Date.parse(sync.previousCheckedAt) / 1000) : null;
  const gap = previous !== null && Number.isFinite(previous) && Number.isFinite(checkedAt) ? checkedAt - previous : null;
  const stalled = previous !== null && gap !== null && gap > SNS_SYNC_STALE_SECONDS;
  const gapMinutes = gap !== null ? Math.round(gap / 60) : 0;
  const syncCheck: MonitorCheckInput = {
    key: "sns_sync",
    status: "ok",
    summary: stalled ? `SNSの定期取得が再開しました（約${gapMinutes}分止まっていました）。` : "約3分ごとに定期取得しています。",
  };

  if (stalled) {
    await ensureSchema(db);
    const row = await db.prepare("SELECT status FROM site_health_checks WHERE check_key = ?1").bind("sns_sync").first<{ status: HealthState }>();
    if (!row || row.status === "ok") {
      // 止まっている間は誰も記録できなかった停止を、再開した時点で「異常」として残す（その場で異常と記録済みなら、下の記録が「復旧」を残す）
      await db.batch([
        auditStatement(
          db,
          "site.health",
          "site_health",
          "sns_sync",
          SNS_SYNC_ACTOR,
          {
            status: gap! > SNS_SYNC_DOWN_SECONDS ? "error" : "warning",
            summary: `SNSの定期取得が約${gapMinutes}分止まっていました（${formatJst(previous)}〜${formatJst(checkedAt)}、再開時に検知）。`,
          },
          previous,
        ),
        auditStatement(
          db,
          "site.health",
          "site_health",
          "sns_sync",
          SNS_SYNC_ACTOR,
          { status: "ok", recoveredFrom: gap! > SNS_SYNC_DOWN_SECONDS ? "error" : "warning", abnormalSince: previous, summary: syncCheck.summary },
          now,
        ),
      ]);
    }
  }
  // 記録を読めなかったときは、取得の成否を判断できないため sns_fetch は記録しない
  const checks = sns ? [fetch, syncCheck] : [syncCheck];
  return recordMonitorChecks(db, checks, now, { actor: SNS_SYNC_ACTOR, markMonitorRun: false, rewriteUnchangedAbnormal: false });
}

/**
 * 同期の後に、SNSの状態の記録（recordSnsHealthAfterSync）を行う。
 * D1が無い・記録に失敗した場合も例外を外へ出さない（SNSの同期そのものと応答には影響させない）。ログには種類だけを残す。
 */
export async function recordSnsHealthSafely(
  env: SocialSyncEnv & { STAFF_DB?: D1Database },
  sync: { previousCheckedAt: string | null; checkedAt: string },
): Promise<RecordResult | null> {
  if (!env.STAFF_DB) return null;
  try {
    const result = await recordSnsHealthAfterSync(env, env.STAFF_DB, sync);
    if (result.alerted.length || result.recovered.length) {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ event: "sns-health", alerted: result.alerted, recovered: result.recovered }));
    }
    return result;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({ event: "sns-health-record-failed", error: err instanceof Error ? err.name : "unknown" }));
    return null;
  }
}

/**
 * 公開中のHTML（ビルド）のSNS投稿が、最新の同期結果に追いついているか（表示のたびに判定する）。
 * 判定は scripts/social-rebuild.mjs・scripts/monitor/site-check.mjs の evaluateSnsBuild と同じ：
 * 一致なら正常。不一致でも、直前のビルドから SNS_STALE_HTML_MINUTES 分以内は「反映待ち」で正常。それ以上なら要確認。
 */
export function evaluateSnsBuildLive(input: {
  latest: string | null;
  built: string | null;
  builtAt: string | null;
  now: number;
}): { state: HealthState; summary: string } {
  if (!input.latest) return { state: "warning", summary: "SNSの同期結果（投稿一覧）を読めませんでした。" };
  if (!input.built) return { state: "warning", summary: "公開中のビルドのSNS情報（/social-build-manifest.json）を読めませんでした。" };
  const builtAtText = input.builtAt ? `（公開中のHTMLのビルド：${formatJst(input.builtAt)}）` : "";
  if (input.latest === input.built) return { state: "ok", summary: `公開中のHTMLは最新のSNS投稿と一致しています${builtAtText}。` };
  const builtAt = input.builtAt ? Date.parse(input.builtAt) : NaN;
  const ageMinutes = Number.isFinite(builtAt) ? Math.max(0, (input.now * 1000 - builtAt) / 60000) : null;
  if (ageMinutes !== null && ageMinutes < SNS_STALE_HTML_MINUTES) {
    return { state: "ok", summary: `新しいSNS投稿（削除・修正を含む）の公開中のHTMLへの反映を待っています${builtAtText}。` };
  }
  return {
    state: "warning",
    summary: `SNSの同期は最新ですが、公開中のHTML（検索エンジン向け）が${SNS_STALE_HTML_MINUTES}分以上古いままです${builtAtText}。閲覧者の画面は表示時に最新の投稿へ更新されます。GitHubのActionsタブで「Refresh social posts」の実行結果を確認してください。`,
  };
}

// ---- ポータルに表示する状態 ----

export interface HealthItem {
  key: string;
  label: string;
  state: HealthState;
  /** 状態の説明（画面にそのまま表示する） */
  summary: string;
  /** 関係する日時（ISO 8601）。無い場合は null */
  at: string | null;
}

/** 異常と復旧の記録（正常から「要確認」「失敗」になったとき、異常から正常に戻ったときに staff_audit_log へ残した記録） */
export interface HealthHistoryEntry {
  at: string;
  key: string;
  label: string;
  state: HealthState;
  /** 異常から正常に戻った記録なら true */
  recovered: boolean;
  summary: string;
}

export interface SiteStatus {
  items: HealthItem[];
  counts: Record<HealthState, number>;
  /** 最近の異常と復旧の記録（新しい順・最大 HISTORY_LIMIT 件） */
  history: HealthHistoryEntry[];
  generatedAt: string;
}

/** 異常と復旧の記録の表示件数 */
export const HISTORY_LIMIT = 10;

/** チェックの種類の表示名（異常と復旧の記録に使う） */
const MONITOR_LABELS: Record<MonitorCheckKey, string> = {
  deploy: "本番デプロイ状態",
  site_update: "サイト更新（自動処理）",
  rss: "RSS・お知らせ一覧の一致",
  sns_build: "SNSの公開中HTML（検索エンジン向け）",
  dialogue_form: "意見交換会の申込フォーム",
  sns_fetch: "SNSの取得（失敗・トークン切れ）",
  sns_sync: "SNSの定期同期（約3分ごと）",
};

export type SiteStatusEnv = AssetsEnv & Partial<SocialSyncEnv> & { STAFF_DB: D1Database };

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);

async function readLiveBuild(env: SiteStatusEnv, origin: string): Promise<{ commitSha: string | null; builtAt: string | null } | null> {
  try {
    const res = await env.ASSETS.fetch(new URL("/build-version.json", origin));
    if (!res.ok) return null;
    const body = (await res.json()) as { commitSha?: unknown; builtAt?: unknown };
    return { commitSha: typeof body.commitSha === "string" ? body.commitSha : null, builtAt: typeof body.builtAt === "string" ? body.builtAt : null };
  } catch {
    return null;
  }
}

/** 公開中のビルドがどのSNSデータから作られたか（scripts/sync-social-posts.mjs が出力する /social-build-manifest.json） */
async function readSnsBuildManifest(
  env: SiteStatusEnv,
  origin: string,
): Promise<{ generatedAt: string | null; count: number | null; feedSignature: string | null } | null> {
  try {
    const res = await env.ASSETS.fetch(new URL("/social-build-manifest.json", origin));
    if (!res.ok) return null;
    const body = (await res.json()) as { generatedAt?: unknown; count?: unknown; feedSignature?: unknown; signature?: unknown };
    const feedSignature = typeof body.feedSignature === "string" ? body.feedSignature : typeof body.signature === "string" ? body.signature : null;
    return {
      generatedAt: typeof body.generatedAt === "string" ? body.generatedAt : null,
      count: typeof body.count === "number" ? body.count : null,
      feedSignature,
    };
  } catch {
    return null;
  }
}

async function readLatestFileNewsDate(env: SiteStatusEnv, origin: string): Promise<string | null> {
  try {
    const res = await env.ASSETS.fetch(new URL("/news/file-items.json", origin));
    if (!res.ok) return null;
    const body = (await res.json()) as { items?: { date?: unknown; key?: unknown }[] };
    const dates = (body.items ?? []).filter((i) => typeof i.key === "string" && i.key.startsWith("article:")).map((i) => i.date).filter((d): d is string => typeof d === "string");
    return dates.length ? dates.sort().at(-1)! : null;
  } catch {
    return null;
  }
}

export async function readSiteStatus(env: SiteStatusEnv, origin: string, now = nowSeconds()): Promise<SiteStatus> {
  const db = env.STAFF_DB;
  await ensureSchema(db);
  await ensureNewsSchema(db);
  const [checkRows, newsRow, pendingRow, liveBuild, latestArticleDate, sns, snsBuild, historyRows] = await Promise.all([
    db.prepare("SELECT check_key, status, summary, since, checked_at FROM site_health_checks").all<CheckRow>(),
    db
      .prepare(
        `SELECT MAX(updated_at) AS updated_at,
                SUM(CASE WHEN is_published = 1 THEN 1 ELSE 0 END) AS published,
                SUM(CASE WHEN is_published = 0 THEN 1 ELSE 0 END) AS unpublished
         FROM news_items WHERE deleted_at IS NULL`,
      )
      .first<{ updated_at: number | null; published: number | null; unpublished: number | null }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM news_items WHERE deleted_at IS NULL AND is_published = 0 AND source_key LIKE 'page:%'")
      .first<{ n: number }>(),
    readLiveBuild(env, origin),
    readLatestFileNewsDate(env, origin),
    env.SOCIAL_POSTS_KV ? readSnsStatus(env as SocialSyncEnv, db).catch(() => null) : Promise.resolve(null),
    readSnsBuildManifest(env, origin),
    db
      .prepare(`SELECT target_id, detail, created_at FROM staff_audit_log WHERE action = 'site.health' ORDER BY id DESC LIMIT ${HISTORY_LIMIT}`)
      .all<{ target_id: string; detail: string; created_at: number }>(),
  ]);
  const checks = new Map((checkRows.results ?? []).map((row) => [row.check_key, row]));
  const monitorRun = checks.get(MONITOR_RUN_KEY);
  const monitorAge = monitorRun ? now - monitorRun.checked_at : null;
  const monitorStale = monitorAge === null || monitorAge > MONITOR_STALE_SECONDS;
  const monitorDelayed = monitorAge !== null && monitorAge > MONITOR_DELAYED_SECONDS;
  /** 定期チェックの結果に添える「いつの結果か」（GitHubの定期実行は遅れることがあるため） */
  const monitorAsOf = monitorRun ? `${formatJst(monitorRun.checked_at)}の定期チェックの結果です。` : "";

  const fromMonitor = (key: MonitorCheckKey, label: string): HealthItem => {
    const row = checks.get(key);
    if (!row) return { key, label, state: "warning", summary: "定期チェックの記録がまだありません。", at: null };
    const sinceText = row.status === "ok" ? "" : `（${formatJst(row.since)} から）`;
    const delayedText = monitorDelayed ? monitorAsOf : "";
    return { key, label, state: row.status, summary: `${row.summary || "問題ありません。"}${sinceText}${delayedText}`, at: iso(monitorRun?.checked_at ?? row.checked_at) };
  };

  const items: HealthItem[] = [];
  // 「本番デプロイ状態」は定期チェック（GitHub Actions）が調べた時点の結果。
  // 「公開中のビルド」は表示のたびに /build-version.json を読んだ現在の値。両者を区別して表示する。
  const deploy = fromMonitor("deploy", "本番デプロイ状態（定期チェック時点）");
  if (checks.get("deploy")) {
    deploy.summary = `${monitorAsOf}${checks.get("deploy")!.summary || "問題ありません。"}${
      checks.get("deploy")!.status === "ok" ? "" : `（${formatJst(checks.get("deploy")!.since)} から）`
    }`;
    const liveBuiltAt = liveBuild?.builtAt ? Date.parse(liveBuild.builtAt) : NaN;
    if (monitorRun && Number.isFinite(liveBuiltAt) && liveBuiltAt / 1000 > monitorRun.checked_at) {
      deploy.summary += `この定期チェックの後に、新しいビルド（${(liveBuild!.commitSha ?? "不明").slice(0, 7)}）が公開されています。現在の公開状態は「公開中のビルド（表示時に確認）」を参照してください。`;
    }
  }
  items.push(deploy);
  items.push(
    liveBuild?.builtAt
      ? {
          key: "live_build",
          label: "公開中のビルド（表示時に確認）",
          state: "ok",
          summary: `公開中のコミット：${(liveBuild.commitSha ?? "不明").slice(0, 7)}（/build-version.json をこの画面の表示時に読み取った現在の値です）`,
          at: liveBuild.builtAt,
        }
      : { key: "live_build", label: "公開中のビルド（表示時に確認）", state: "warning", summary: "公開中のビルド情報（/build-version.json）を読めませんでした。", at: null },
  );
  const newsUpdatedAt = iso(newsRow?.updated_at ?? null);
  items.push({
    key: "news_updated",
    label: "最新のお知らせ更新",
    state: "ok",
    summary: `${newsUpdatedAt ? "執行部ポータルでお知らせを最後に更新した日時です。" : "執行部ポータルでの更新記録はありません。"}記事ファイルの最新掲載日：${latestArticleDate ?? "不明"}`,
    at: newsUpdatedAt,
  });
  items.push({
    key: "news_publication",
    label: "お知らせの公開状況",
    state: "ok",
    summary: `執行部ポータルのお知らせ：公開中 ${newsRow?.published ?? 0}件／非公開（下書きを含む） ${newsRow?.unpublished ?? 0}件。記事ファイルのお知らせは別に公開しています。`,
    at: null,
  });

  const facebook = sns?.platforms.find((p) => p.platform === "facebook");
  if (!sns || !facebook) {
    items.push({ key: "facebook_success", label: "Facebookの最終取得成功", state: "warning", summary: "SNS取得の記録を読めませんでした。", at: null });
  } else if (facebook.state === "not_configured") {
    items.push({ key: "facebook_success", label: "Facebookの最終取得成功", state: "warning", summary: "Facebookの連携が設定されていません。", at: null });
  } else {
    const lastSuccess = facebook.lastSuccessAt ?? sns.lastSuccessAt;
    items.push({
      key: "facebook_success",
      label: "Facebookの最終取得成功",
      state: facebook.state === "ok" ? "ok" : facebook.state === "error" ? "error" : "warning",
      summary: facebook.state === "ok" ? "正常に取得できています。" : facebook.state === "error" ? "取得に失敗しています（下の「SNS取得エラー」を参照）。" : "まだ同期の記録がありません。",
      at: lastSuccess,
    });
  }
  items.push({
    key: "facebook_latest_post",
    label: "最新のFacebook投稿",
    state: "ok",
    summary: facebook?.latestPostAt ? "保存済みの投稿のうち最も新しい投稿の日時です。" : "保存済みのFacebook投稿はありません。",
    at: facebook?.latestPostAt ?? null,
  });

  // SNSの項目は、定期チェック（GitHub Actions）を待たず、表示のたびにKVの同期記録から判定する（evaluateSnsHealth）。
  //   最終同期   … SNSの定期取得（約3分ごと）を最後に実行した日時。閲覧者の画面（実行時API）はこの内容で最新になる
  //   最終ビルド … 公開中のHTML（検索エンジンが読む内容）に含まれるSNS投稿を取り込んだ日時
  const snsHealth = evaluateSnsHealth(sns, now);
  items.push({
    key: "sns_last_sync",
    label: "SNSの最終同期",
    state: snsHealth.sync.status,
    summary: snsHealth.sync.summary,
    at: sns?.lastCheckedAt ?? null,
  });
  items.push(
    snsBuild?.generatedAt
      ? {
          key: "sns_build_time",
          label: "SNSを反映した最終ビルド",
          state: "ok",
          summary: `公開中のHTML（検索エンジン向け）に含まれるSNS投稿（${snsBuild.count ?? "?"}件）を取り込んだ日時です。`,
          at: snsBuild.generatedAt,
        }
      : { key: "sns_build_time", label: "SNSを反映した最終ビルド", state: "warning", summary: "公開中のビルドのSNS情報（/social-build-manifest.json）を読めませんでした。", at: null },
  );
  const snsBuildLive = evaluateSnsBuildLive({
    latest: sns?.postsSignature ?? null,
    built: snsBuild?.feedSignature ?? null,
    builtAt: snsBuild?.generatedAt ?? null,
    now,
  });
  items.push({
    key: "sns_build",
    label: "SNSの公開中HTML（検索エンジン向け・表示時に確認）",
    state: snsBuildLive.state,
    summary: snsBuildLive.summary,
    at: snsBuild?.generatedAt ?? null,
  });

  const failing = (sns?.platforms ?? []).filter((p) => p.state === "error");
  items.push({
    key: "sns_errors",
    label: "SNS取得エラー",
    state: snsHealth.fetch.status,
    summary: snsHealth.fetch.summary,
    at: failing[0]?.failingSince ?? sns?.lastCheckedAt ?? null,
  });

  const pending = pendingRow?.n ?? 0;
  items.push({
    key: "pending_news",
    label: "確認待ちのお知らせ",
    state: pending > 0 ? "warning" : "ok",
    summary: pending > 0 ? `${pending}件あります。お知らせ管理（/staff/news/）で内容を確認し、公開してください。` : "ありません。",
    at: null,
  });
  items.push(fromMonitor("site_update", "サイト更新（自動処理）"));
  items.push(fromMonitor("rss", "RSS・お知らせ一覧の一致"));
  items.push(fromMonitor("dialogue_form", "意見交換会の申込フォーム"));
  items.push({
    key: "monitor",
    label: "定期チェック（GitHub Actions）",
    state: monitorStale ? "warning" : "ok",
    summary: !monitorRun
      ? "定期チェック（GitHub Actions「Site monitor」）の記録がまだありません。"
      : monitorStale
        ? `定期チェック（GitHub Actions「Site monitor」）が約${Math.floor(monitorAge! / 3600)}時間動いていません。GitHubのActionsタブで、定期実行が止まっていないか確認してください。SNSの状態と公開中のビルドは、この画面の表示時に確認しています。`
        : monitorDelayed
          ? `1時間ごとの予定ですが、GitHubの混雑で遅れています（約${Math.floor(monitorAge! / 3600)}時間前に実行）。SNSの状態と公開中のビルドは、この画面の表示時に確認しています。`
          : "1時間ごとに動いています。",
    at: iso(monitorRun?.checked_at ?? null),
  });

  const counts: Record<HealthState, number> = { ok: 0, warning: 0, error: 0 };
  for (const item of items) counts[item.state]++;
  const history: HealthHistoryEntry[] = (historyRows.results ?? []).flatMap((row) => {
    let detail: { status?: unknown; summary?: unknown; recoveredFrom?: unknown } = {};
    try {
      detail = JSON.parse(row.detail) as typeof detail;
    } catch {
      return [];
    }
    const state = detail.status === "error" || detail.status === "warning" || detail.status === "ok" ? detail.status : null;
    if (!state) return [];
    // 「正常」の記録は復旧の記録だけ（recoveredFrom を持つ）
    if (state === "ok" && typeof detail.recoveredFrom !== "string") return [];
    return [
      {
        at: new Date(row.created_at * 1000).toISOString(),
        key: row.target_id,
        label: MONITOR_LABELS[row.target_id as MonitorCheckKey] ?? row.target_id,
        state,
        recovered: state === "ok",
        summary: typeof detail.summary === "string" ? detail.summary : "",
      },
    ];
  });

  return { items, counts, history, generatedAt: new Date(now * 1000).toISOString() };
}
