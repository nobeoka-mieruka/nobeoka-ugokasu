// SNSの監視（取得失敗・トークン切れ・同期停止・復旧）のテストです。
//   server/siteHealth.ts（evaluateSnsHealth・recordSnsHealthAfterSync・evaluateSnsBuildLive・readSiteStatus）
//   functions/api/admin/sync-social-posts.ts（3分ごとの定期同期からの記録）
//   scripts/monitor/site-check.mjs（evaluateSnsFeed・shouldFailJob）
//   src/scripts/activityGrid.ts（SNSで削除された投稿を表示時に取り除く判定）
// D1はNode標準のSQLite（node:sqlite）、KVはメモリ上の偽物、Meta APIは偽物です。実際のSNS・Cloudflare・GitHubへは一切アクセスしません。
// テストで使う秘密キー・トークンは、すべてテスト用の架空の値です。
//
// 実行: npm run test:sns-monitoring

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { captureLogs, testRunner } from "./helpers/staffHarness";
import { FakeD1 } from "./helpers/fakeD1";
import { resetSchemaCache } from "../../server/staffAuth";
import { resetNewsSchemaCache } from "../../server/newsItems";
import { resetSnsAdminSchemaCache, type SnsStatus } from "../../server/snsAdmin";
import {
  MONITOR_DELAYED_SECONDS,
  MONITOR_STALE_SECONDS,
  SNS_REBUILD_INTERVAL_MINUTES,
  SNS_STALE_HTML_MINUTES,
  SNS_SYNC_ACTOR,
  SNS_SYNC_DOWN_SECONDS,
  SNS_SYNC_STALE_SECONDS,
  evaluateSnsBuildLive,
  evaluateSnsHealth,
  readSiteStatus,
  recordMonitorChecks,
  resetSiteHealthSchemaCache,
} from "../../server/siteHealth";
import { postsSignature } from "../../server/kv";
import { onRequestPost as syncApi } from "../../functions/api/admin/sync-social-posts";
import { evaluateSnsFeed, shouldFailJob, SNS_SYNC_DOWN_MINUTES, SNS_SYNC_STALE_MINUTES } from "../monitor/site-check.mjs";
import { MIN_REBUILD_INTERVAL_MINUTES, STALE_HTML_MINUTES } from "../social-rebuild.mjs";
import { staleSocialPostKeys } from "../../src/scripts/activityGrid";

const logs = captureLogs();
const { test, done } = testRunner(() => {
  resetSchemaCache();
  resetNewsSchemaCache();
  resetSnsAdminSchemaCache();
  resetSiteHealthSchemaCache();
  logs.lines.length = 0;
});

const ORIGIN = "https://nobeoka-ugokasu.pages.dev";
const META_TOKEN = "EAAG-test-meta-token-NEVER-LOG-0000000000";
const CRON_SECRET = "test-cron-secret-NEVER-LOG-0000";
const HEARTBEAT_KEY = "social-posts:heartbeat:v1";
const CACHE_KEY = "social-posts:cache:v1";

class MemoryKV {
  store = new Map<string, string>();
  async get(key: string, type?: string) {
    const value = this.store.get(key);
    if (value === undefined) return null;
    return type === "json" ? JSON.parse(value) : value;
  }
  async put(key: string, value: string) {
    this.store.set(key, typeof value === "string" ? value : String(value));
  }
  async getWithMetadata() {
    return { value: null, metadata: null };
  }
}

// ---- 偽のMeta API（graph.facebook.com）。mode で応答を切り替える ----
let metaMode: "ok" | "token_expired" | "deleted_one" = "ok";
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname !== "graph.facebook.com") throw new Error(`unexpected fetch: ${url.hostname}`);
  if (metaMode === "token_expired") {
    // 実際のAPIのエラー文にトークンが含まれていても、記録・ログ・画面に出さないことを確認する
    return new Response(JSON.stringify({ error: { message: `Error validating access token: ${META_TOKEN}`, code: 190, error_subcode: 463 } }), { status: 400 });
  }
  const data = [
    { id: "page_2", message: "看板を設置しました", created_time: "2026-11-10T10:00:00+0000", permalink_url: "https://www.facebook.com/p/2" },
    { id: "page_1", message: "駅前で街頭活動をしました", created_time: "2026-11-05T10:00:00+0000", permalink_url: "https://www.facebook.com/p/1" },
  ];
  return Response.json({ data: metaMode === "deleted_one" ? data.slice(1) : data });
}) as typeof fetch;

function makeSyncEnv(withDb = true) {
  const kv = new MemoryKV();
  const db = new FakeD1() as unknown as D1Database;
  const env: Record<string, unknown> = {
    SOCIAL_POSTS_KV: kv as unknown as KVNamespace,
    FACEBOOK_PAGE_ID: "100000000000000",
    META_ACCESS_TOKEN: META_TOKEN,
    SOCIAL_CRON_SECRET: CRON_SECRET,
  };
  if (withDb) env.STAFF_DB = db;
  return { env, kv, db };
}

/** 定期実行Worker（worker/social-cron）と同じ呼び出し方で同期する */
async function cronSync(env: Record<string, unknown>) {
  const request = new Request(`${ORIGIN}/api/admin/sync-social-posts`, { method: "POST", headers: { Authorization: `Bearer ${CRON_SECRET}` } });
  const res = await syncApi({ request, env } as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** 前回の同期日時を書き換える（同期が止まっていた状態を作る） */
async function setLastSync(kv: MemoryKV, minutesAgo: number) {
  const heartbeat = JSON.parse(kv.store.get(HEARTBEAT_KEY)!);
  heartbeat.checkedAt = new Date(Date.now() - minutesAgo * 60000).toISOString();
  kv.store.set(HEARTBEAT_KEY, JSON.stringify(heartbeat));
}

const auditRows = (db: D1Database) =>
  (db as unknown as FakeD1)
    .prepare("SELECT target_id, actor_email, detail, created_at FROM staff_audit_log WHERE action = 'site.health' ORDER BY id")
    .all<{ target_id: string; actor_email: string; detail: string; created_at: number }>()
    .then((r) => (r.results ?? []).map((row) => ({ ...row, detail: JSON.parse(row.detail) as { status: string; summary: string; recoveredFrom?: string } })));
const checkRow = (db: D1Database, key: string) =>
  (db as unknown as FakeD1).prepare("SELECT status, summary, since FROM site_health_checks WHERE check_key = ?1").bind(key).first<{ status: string; summary: string; since: number }>();

const assetsWith = (files: Record<string, unknown>) =>
  ({
    fetch: async (input: RequestInfo | URL) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
      return path in files ? new Response(JSON.stringify(files[path]), { status: 200 }) : new Response("not found", { status: 404 });
    },
  }) as unknown as Fetcher;

// ---- 判定（evaluateSnsHealth） ----

const NOW = 1_800_000_000;
const snsStatus = (over: Partial<SnsStatus> & { fbState?: "ok" | "error" | "not_configured"; errorKind?: string | null; syncedSecondsAgo?: number | null }): SnsStatus => ({
  platforms: [
    {
      platform: "facebook",
      state: over.fbState ?? "ok",
      postCount: 2,
      errorKind: (over.errorKind ?? null) as never,
      lastSuccessAt: null,
      lastFailureAt: null,
      failingSince: null,
      latestPostAt: null,
    },
    { platform: "instagram", state: "not_configured", postCount: 0, errorKind: null, lastSuccessAt: null, lastFailureAt: null, failingSince: null, latestPostAt: null },
    { platform: "threads", state: "not_configured", postCount: 0, errorKind: null, lastSuccessAt: null, lastFailureAt: null, failingSince: null, latestPostAt: null },
  ],
  lastCheckedAt: over.syncedSecondsAgo === null ? null : new Date((NOW - (over.syncedSecondsAgo ?? 60)) * 1000).toISOString(),
  lastSuccessAt: null,
  postsUpdatedAt: null,
  recentPosts: [],
  manualSyncAvailableAt: null,
  postsSignature: null,
});

await test("1. 判定：トークン切れは「失敗」で更新を案内。未設定のSNSは失敗にしない。記録を読めなければ「要確認」", () => {
  const expired = evaluateSnsHealth(snsStatus({ fbState: "error", errorKind: "token_expired" }), NOW);
  assert.equal(expired.fetch.status, "error");
  assert.match(expired.fetch.summary, /Facebook：トークンの更新が必要。SNS管理（\/staff\/sns\/）の案内に沿ってトークンを更新/);
  assert.equal(evaluateSnsHealth(snsStatus({ fbState: "error", errorKind: "network_error" }), NOW).fetch.summary.startsWith("Facebook：通信エラー"), true);
  const ok = evaluateSnsHealth(snsStatus({}), NOW);
  assert.deepEqual([ok.fetch.status, ok.sync.status], ["ok", "ok"], "Instagram・Threadsが未設定でも正常");
  const unreadable = evaluateSnsHealth(null, NOW);
  assert.deepEqual([unreadable.fetch.status, unreadable.sync.status], ["warning", "warning"]);
});

await test("2. 判定：同期の停止は15分を超えたら「要確認」、60分を超えたら「失敗」。記録が無ければ「要確認」", () => {
  assert.equal(evaluateSnsHealth(snsStatus({ syncedSecondsAgo: SNS_SYNC_STALE_SECONDS }), NOW).sync.status, "ok");
  const stale = evaluateSnsHealth(snsStatus({ syncedSecondsAgo: SNS_SYNC_STALE_SECONDS + 60 }), NOW).sync;
  assert.equal(stale.status, "warning");
  assert.match(stale.summary, /約16分実行されていません.*nobeoka-ugokasu-social-cron/);
  assert.equal(evaluateSnsHealth(snsStatus({ syncedSecondsAgo: SNS_SYNC_DOWN_SECONDS + 60 }), NOW).sync.status, "error");
  assert.equal(evaluateSnsHealth(snsStatus({ syncedSecondsAgo: null }), NOW).sync.status, "warning");
});

// ---- 3分ごとの同期からの記録（取得失敗・復旧） ----

await test("3. 正常な同期：Facebookの取得・保存はこれまでどおり。応答の項目は変えず、正常のままなら異常の記録を残さない", async () => {
  metaMode = "ok";
  const { env, db } = makeSyncEnv();
  const first = await cronSync(env);
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.body).sort(), [
    "changed", "checkedAt", "facebookFetched", "imagesDownloaded", "imagesFailed", "instagramFetched", "ok", "savedCount", "skippedReason", "status", "threadsFetched",
  ].sort(), "定期実行Workerへの応答は従来と同じ項目だけ");
  assert.deepEqual([first.body.ok, first.body.facebookFetched, first.body.savedCount], [true, 2, 2]);
  await cronSync(env);
  assert.equal((await auditRows(db)).length, 0, "正常のままなら異常・復旧の記録は無い");
  assert.equal((await checkRow(db, "sns_fetch"))?.status, "ok");
  assert.equal((await checkRow(db, "sns_sync"))?.status, "ok");
});

await test("4. 取得失敗（トークン切れ）→ 続く失敗 → 復旧：異常と復旧を1回ずつ記録する。投稿は消えず、トークンは記録・ログに出さない", async () => {
  metaMode = "ok";
  const { env, db, kv } = makeSyncEnv();
  await cronSync(env);

  metaMode = "token_expired";
  const failed = await cronSync(env);
  assert.equal(failed.status, 200, "取得に失敗しても同期の応答は従来どおり");
  assert.equal(failed.body.ok, false);
  let audit = await auditRows(db);
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].target_id, audit[0].actor_email, audit[0].detail.status], ["sns_fetch", SNS_SYNC_ACTOR, "error"]);
  assert.match(audit[0].detail.summary, /Facebook：トークンの更新が必要/);
  const since = (await checkRow(db, "sns_fetch"))!.since;

  await cronSync(env);
  await cronSync(env);
  audit = await auditRows(db);
  assert.equal(audit.length, 1, "失敗が続いても記録は最初の1回だけ（3分ごとに増やさない）");
  assert.equal((await checkRow(db, "sns_fetch"))!.since, since, "異常の開始日時は最初のまま");
  const cache = JSON.parse(kv.store.get(CACHE_KEY)!);
  assert.equal(cache.posts.length, 2, "取得に失敗している間も、直前の投稿は表示され続ける");

  metaMode = "ok";
  await cronSync(env);
  audit = await auditRows(db);
  assert.equal(audit.length, 2);
  assert.deepEqual([audit[1].target_id, audit[1].detail.status, audit[1].detail.recoveredFrom], ["sns_fetch", "ok", "error"], "復旧を記録する");
  assert.equal((await checkRow(db, "sns_fetch"))!.status, "ok");

  const everything = JSON.stringify(audit) + JSON.stringify(await checkRow(db, "sns_fetch")) + logs.lines.join("\n");
  assert.ok(!everything.includes(META_TOKEN) && !everything.includes(CRON_SECRET), "トークン・秘密キーを記録・ログに出さない");
});

// ---- 同期の停止・再開 ----

await test("5. 同期が止まっていた（前回から2時間空いた）：再開した同期が「停止」と「再開（復旧）」を記録する", async () => {
  metaMode = "ok";
  const { env, db, kv } = makeSyncEnv();
  await cronSync(env);
  await setLastSync(kv, 120);
  await cronSync(env);
  const audit = await auditRows(db);
  assert.equal(audit.length, 2);
  assert.deepEqual([audit[0].target_id, audit[0].detail.status], ["sns_sync", "error"], "60分を超える停止は「失敗」");
  assert.match(audit[0].detail.summary, /約120分止まっていました.*再開時に検知/);
  assert.ok(audit[0].created_at < audit[1].created_at, "停止の記録は、止まり始めた日時で残す");
  assert.deepEqual([audit[1].target_id, audit[1].detail.status], ["sns_sync", "ok"]);
  assert.match(audit[1].detail.summary, /再開しました/);
  assert.equal((await checkRow(db, "sns_sync"))!.status, "ok");

  // 3分おきの通常の同期では何も増えない。20分の空きは「要確認」として残す
  await cronSync(env);
  assert.equal((await auditRows(db)).length, 2);
  await setLastSync(kv, 20);
  await cronSync(env);
  const after = await auditRows(db);
  assert.equal(after.length, 4);
  assert.equal(after[2].detail.status, "warning");
});

await test("6. 停止中に定期チェックが「失敗」を記録済みなら、再開時は「復旧」だけを記録する（二重に残さない）", async () => {
  metaMode = "ok";
  const { env, db, kv } = makeSyncEnv();
  await cronSync(env);
  // GitHub Actionsの定期チェック（site-check.mjs）が停止を見つけて記録した状態
  await recordMonitorChecks(db, [{ key: "sns_sync", status: "error", summary: "SNSの定期取得が約90分実行されていません" }]);
  await setLastSync(kv, 95);
  await cronSync(env);
  const audit = await auditRows(db);
  assert.deepEqual(
    audit.map((a) => [a.target_id, a.detail.status]),
    [
      ["sns_sync", "error"],
      ["sns_sync", "ok"],
    ],
  );
  assert.equal(audit[1].detail.recoveredFrom, "error");
});

await test("7. 記録に失敗しても、SNSの同期と応答には影響しない（D1が無い・D1が壊れている）", async () => {
  metaMode = "ok";
  const noDb = makeSyncEnv(false);
  const res = await cronSync(noDb.env);
  assert.deepEqual([res.status, res.body.ok, res.body.savedCount], [200, true, 2]);

  const broken = makeSyncEnv();
  broken.env.STAFF_DB = {
    prepare() {
      throw new Error("d1 unavailable");
    },
    batch() {
      throw new Error("d1 unavailable");
    },
  };
  const res2 = await cronSync(broken.env);
  assert.deepEqual([res2.status, res2.body.ok, res2.body.savedCount], [200, true, 2], "Facebookの3分ごとの同期は止めない");
  assert.ok(JSON.parse(broken.kv.store.get(CACHE_KEY)!).posts.length === 2);
  assert.ok(logs.lines.some((l) => l.includes("sns-health-record-failed")));
});

// ---- 執行部ポータル：GitHub Actionsが遅れても最新の状態を見られる ----

async function portalEnv(minutesSinceSync: number, fbState: "ok" | "error") {
  const db = new FakeD1() as unknown as D1Database;
  const kv = new MemoryKV();
  const posts = [{ platform: "facebook", id: "1", title: "看板", description: "", publishedAt: "2026-11-05T10:00:00.000Z", permalink: "https://www.facebook.com/p/1" }];
  kv.store.set(
    HEARTBEAT_KEY,
    JSON.stringify({
      checkedAt: new Date((NOW - minutesSinceSync * 60) * 1000).toISOString(),
      lastSuccessAt: "2026-11-05T10:00:00.000Z",
      status: { facebook: fbState, instagram: "not_configured", threads: "not_configured" },
      platforms: { facebook: { lastSuccessAt: "2026-11-05T10:00:00.000Z", lastFailureAt: null, errorKind: fbState === "error" ? "token_expired" : null, failingSince: null } },
    }),
  );
  kv.store.set(CACHE_KEY, JSON.stringify({ posts, updatedAt: "2026-11-05T10:00:00.000Z", status: { facebook: "ok" }, signature: postsSignature(posts as never) }));
  const env = {
    STAFF_DB: db,
    SOCIAL_POSTS_KV: kv as unknown as KVNamespace,
    FACEBOOK_PAGE_ID: "100000000000000",
    META_ACCESS_TOKEN: META_TOKEN,
    ASSETS: assetsWith({
      "/build-version.json": { commitSha: "802bf2b000000000000000000000000000000000", builtAt: new Date((NOW - 600) * 1000).toISOString() },
      "/social-build-manifest.json": { generatedAt: new Date((NOW - 7200) * 1000).toISOString(), feedSignature: postsSignature(posts as never), count: 1 },
    }),
  };
  return env;
}
const item = (status: Awaited<ReturnType<typeof readSiteStatus>>, key: string) => status.items.find((i) => i.key === key)!;

await test("8. ポータル：定期チェック（GitHub Actions）が一度も動いていなくても、SNSの停止・取得失敗は表示時に分かる", async () => {
  const stopped = await readSiteStatus(await portalEnv(90, "ok"), ORIGIN, NOW);
  assert.equal(item(stopped, "sns_last_sync").state, "error", "90分止まっている");
  const expired = await readSiteStatus(await portalEnv(2, "error"), ORIGIN, NOW);
  assert.equal(item(expired, "sns_errors").state, "error");
  assert.match(item(expired, "sns_errors").summary, /トークンの更新が必要/);
  assert.equal(item(expired, "sns_last_sync").state, "ok");
  assert.equal(item(expired, "sns_build").state, "ok", "公開中のHTMLとの照合も表示時に行う");
  assert.match(item(expired, "sns_build").label, /表示時に確認/);
});

await test("9. ポータル：定期チェックが遅れている（3時間超）ときは「遅れている」と添え、24時間を超えたら「要確認」", async () => {
  const env = await portalEnv(2, "ok");
  await recordMonitorChecks(env.STAFF_DB, [{ key: "deploy", status: "ok", summary: "本番はmainの最新コミット（fb1a0f6）です。" }], NOW - MONITOR_DELAYED_SECONDS - 3600);
  const delayed = await readSiteStatus(env, ORIGIN, NOW);
  assert.equal(item(delayed, "monitor").state, "ok");
  assert.match(item(delayed, "monitor").summary, /GitHubの混雑で遅れています/);
  const stale = await readSiteStatus(env, ORIGIN, NOW + MONITOR_STALE_SECONDS);
  assert.equal(item(stale, "monitor").state, "warning");
});

await test("10. ポータル：「本番デプロイ状態」は定期チェック時点の結果と明示し、その後に公開されたビルドがあれば「公開中のビルド」を参照するよう示す", async () => {
  const env = await portalEnv(2, "ok");
  // 公開中のビルドは NOW-600 秒。定期チェックはそれより前（NOW-5時間）
  await recordMonitorChecks(env.STAFF_DB, [{ key: "deploy", status: "ok", summary: "本番はmainの最新コミット（fb1a0f6）です。" }], NOW - 5 * 3600);
  const status = await readSiteStatus(env, ORIGIN, NOW);
  const deploy = item(status, "deploy");
  const live = item(status, "live_build");
  assert.match(deploy.label, /定期チェック時点/);
  assert.match(deploy.summary, /の定期チェックの結果です。本番はmainの最新コミット（fb1a0f6）です。/);
  assert.match(deploy.summary, /この定期チェックの後に、新しいビルド（802bf2b）が公開されています/);
  assert.match(live.label, /表示時に確認/);
  assert.match(live.summary, /802bf2b/);
  assert.notEqual(deploy.at, live.at, "それぞれの日時（定期チェックの実行日時／公開中のビルドの日時）を別に出す");
});

await test("11. ポータル：異常と復旧の記録に、SNSの同期から残した記録も「復旧」と分かる形で出る", async () => {
  metaMode = "ok";
  const { env, db, kv } = makeSyncEnv();
  await cronSync(env);
  metaMode = "token_expired";
  await cronSync(env);
  metaMode = "ok";
  await setLastSync(kv, 30);
  await cronSync(env);
  const status = await readSiteStatus({ ...(env as object), STAFF_DB: db, ASSETS: assetsWith({}) } as never, ORIGIN);
  const history = status.history.map((h) => [h.key, h.state, h.recovered]);
  // 最後の同期で、同期の停止（再開時に検知）と再開、取得の復旧をまとめて記録する（新しい順）
  assert.deepEqual(history, [
    ["sns_fetch", "ok", true],
    ["sns_sync", "ok", true],
    ["sns_sync", "warning", false],
    ["sns_fetch", "error", false],
  ]);
  assert.equal(status.history[3].label, "SNSの取得（失敗・トークン切れ）");
  assert.ok(!JSON.stringify(status).includes(META_TOKEN));
});

// ---- 公開中のHTMLの照合（表示時） ----

await test("12. 公開中のHTMLの照合：一致は正常、不一致でもビルドから60分以内は反映待ち、それ以上は要確認。基準値は再ビルドの判定と同じ", () => {
  assert.equal(SNS_REBUILD_INTERVAL_MINUTES, MIN_REBUILD_INTERVAL_MINUTES, "20分間の再ビルド抑制と同じ値");
  assert.equal(SNS_STALE_HTML_MINUTES, STALE_HTML_MINUTES);
  const builtAt = (minutes: number) => new Date((NOW - minutes * 60) * 1000).toISOString();
  assert.equal(evaluateSnsBuildLive({ latest: "a", built: "a", builtAt: builtAt(300), now: NOW }).state, "ok");
  assert.equal(evaluateSnsBuildLive({ latest: "b", built: "a", builtAt: builtAt(10), now: NOW }).state, "ok");
  assert.equal(evaluateSnsBuildLive({ latest: "b", built: "a", builtAt: builtAt(90), now: NOW }).state, "warning");
  assert.equal(evaluateSnsBuildLive({ latest: null, built: "a", builtAt: builtAt(90), now: NOW }).state, "warning");
});

// ---- 定期チェック（GitHub Actions）側の判定 ----

await test("13. 定期チェック：公開APIから取得失敗・同期停止を判定し、「失敗」があればジョブを失敗にする（GitHubの通知のため）", () => {
  const now = Date.parse("2026-12-02T07:00:00Z");
  const feed = (minutes: number, facebook: string) => ({ checkedAt: new Date(now - minutes * 60000).toISOString(), status: { facebook, instagram: "not_configured", threads: "not_configured" } });
  assert.deepEqual(evaluateSnsFeed({ feed: feed(2, "ok"), now }).map((c) => c.status), ["ok", "ok"]);
  const failing = evaluateSnsFeed({ feed: feed(2, "error"), now });
  assert.equal(failing[0].status, "error");
  assert.match(failing[0].summary, /Facebookの投稿の取得に失敗/);
  assert.equal(evaluateSnsFeed({ feed: feed(20, "ok"), now })[1].status, "warning");
  assert.equal(evaluateSnsFeed({ feed: feed(90, "ok"), now })[1].status, "error");
  assert.deepEqual(evaluateSnsFeed({ feed: null, now }).map((c) => c.status), ["warning", "warning"]);
  assert.equal(SNS_SYNC_STALE_MINUTES * 60, SNS_SYNC_STALE_SECONDS, "ポータルと同じ基準");
  assert.equal(SNS_SYNC_DOWN_MINUTES * 60, SNS_SYNC_DOWN_SECONDS);
  assert.equal(shouldFailJob(failing), true);
  assert.equal(shouldFailJob(evaluateSnsFeed({ feed: feed(20, "ok"), now })), false, "「要確認」だけではジョブを失敗にしない");
});

// ---- SNSで削除された投稿の画面反映 ----

await test("14. 削除された投稿：取得に成功しているSNSで最新の同期結果に無い投稿だけを取り除く（失敗中・未設定のSNSは残す）", () => {
  const existing = ["facebook:page_1", "facebook:page_2", "instagram:9"];
  const latest = [{ platform: "facebook", id: "page_1" }];
  assert.deepEqual(staleSocialPostKeys(existing, latest, { facebook: "ok", instagram: "not_configured" }), ["facebook:page_2"]);
  assert.deepEqual(staleSocialPostKeys(existing, latest, { facebook: "error", instagram: "ok" }), ["instagram:9"], "取得に失敗しているSNSの投稿は消さない");
  assert.deepEqual(staleSocialPostKeys(existing, [], {}), [], "状態が分からなければ何も消さない");
});

await test("15. 削除された投稿：SNSで削除すると、次の同期結果から外れる（表示時に画面から取り除かれる）", async () => {
  metaMode = "ok";
  const { env, kv } = makeSyncEnv();
  await cronSync(env);
  metaMode = "deleted_one";
  const res = await cronSync(env);
  assert.equal(res.body.changed, true, "削除も「変化あり」になり、再ビルドの判定対象になる");
  const cache = JSON.parse(kv.store.get(CACHE_KEY)!);
  assert.deepEqual(staleSocialPostKeys(["facebook:page_1", "facebook:page_2"], cache.posts, cache.status), ["facebook:page_2"]);
});

// ---- 秘密情報の扱い ----

await test("16. 通知先・デプロイフックのURLをソースコードに書かない", () => {
  const roots = ["server", "functions", "worker", "scripts", "src", ".github"];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules") continue;
      const path = `${dir}/${name}`;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|mjs|js|astro|yml|toml|json)$/.test(name)) files.push(path);
    }
  };
  roots.forEach(walk);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/api\.cloudflare\.com\/client\/v4\/pages\/webhooks\/deploy_hooks\/[0-9a-f-]{8,}/i.test(text), `${file} にデプロイフックのURLがある`);
    assert.ok(!/hooks\.slack\.com\/services\/[A-Z0-9]/.test(text) && !/discord(app)?\.com\/api\/webhooks\/\d/.test(text), `${file} に通知先のURLがある`);
  }
});

logs.restore();
done();
