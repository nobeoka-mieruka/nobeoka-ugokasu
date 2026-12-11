// SNS同期（server/socialSync.ts）・画像配信（functions/api/social-image.ts）・公開API
//（server/socialFeed.ts）の動作確認テストです。SNSのAPI・画像CDN・Cloudflare KVはすべて
// テスト内の偽物（モック）に置き換え、実際のSNSへは一切アクセスしません。
//
// 実行: npm run test:social

import assert from "node:assert/strict";
import sharp from "sharp";
import type { SocialSyncEnv } from "../../server/env";
import { classifySyncError, planSyncWrites, runSocialSync, summarizeForLog } from "../../server/socialSync";
import { MIN_SYNC_WRITE_INTERVAL_MS, readFeedState, SYNC_STALE_AFTER_MS, SYNC_STATE_REFRESH_MS } from "../../server/kv";
import type { SocialSyncHeartbeat } from "../../server/kv";
import { runYoutubeSync, YOUTUBE_REWRITE_UNCHANGED_MS } from "../../server/youtubeSync";
import { getSocialFeed } from "../../server/socialFeed";
import { IMAGE_RESAVE_MIN_INTERVAL_MS, readImageSize, sameImageSource } from "../../server/socialImages";
import { onRequestGet as socialImageGet } from "../../functions/api/social-image";
import { onRequestPost as adminSyncPost } from "../../functions/api/admin/sync-social-posts";

// ---- 偽のKV ----
class MemoryKV {
  store = new Map<string, { value: string | Uint8Array; metadata: unknown }>();
  puts: string[] = [];
  /** true にすると put が失敗する（Cloudflare KV の1日の書き込み上限に達した状態の再現） */
  failPuts = false;
  async get(key: string, type?: string) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (type === "json") return JSON.parse(entry.value as string);
    return entry.value;
  }
  async getWithMetadata(key: string, type?: string) {
    const entry = this.store.get(key);
    if (!entry) return { value: null, metadata: null };
    const v = entry.value;
    const value = type === "arrayBuffer" && v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v;
    return { value, metadata: entry.metadata };
  }
  async put(key: string, value: string | Uint8Array, options?: { metadata?: unknown }) {
    if (this.failPuts) throw new Error("KV put() limit exceeded for the day.");
    this.puts.push(key);
    this.store.set(key, { value, metadata: options?.metadata ?? null });
  }
}

// ---- テスト用の画像（横長・縦長・正方形） ----
const jpeg = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 230, g: 120, b: 40 } } }).jpeg().toBuffer();
const landscape = await jpeg(720, 480);
const portrait = await jpeg(540, 720);
const square = await jpeg(600, 600);
const png = await sharp({ create: { width: 320, height: 200, channels: 4, background: "#fff" } }).png().toBuffer();

const LONG_TEXT = `${"延岡の地域活動について。".repeat(40)}\n詳しくは https://example.com/very/long/path/that/should/wrap/${"x".repeat(80)} をご覧ください🎉😊📣`;

// ---- 偽のSNS API・画像CDN ----
let facebookMode: "ok" | "error" = "ok";
let instagramMode: "ok" | "error" = "error";
let threadsMode: "ok" | "error" = "ok";
const imageFetches: string[] = [];
// 画像配信サーバー名（同じ画像でも取得のたびに変わることがある）
let cdnHost = "scontent-nrt1-1.xx.fbcdn.net";
/** 本文の編集の再現用（page_2 の本文の末尾に付ける） */
let editSuffix = "";
/** 新しい投稿の再現用 */
let extraFacebookPosts: Record<string, unknown>[] = [];
/** 画像のファイル名の揺れの再現用（"~b" などを付ける。偽の画像CDNは ~ 以降を無視する） */
let cdnVariant = "";
const cdn = (name: string) => `https://${cdnHost}/v/t39/${name}${cdnVariant}.jpg?oe=6AA3D6F0&_nc_ohc=SIGNED&oh=00_SECRETISH`;

const facebookPosts = () => [
  ...extraFacebookPosts,
  { id: "page_1", message: "📣 看板を設置しました！\n\n#延岡", created_time: "2026-10-01T10:00:00+0000", permalink_url: "https://www.facebook.com/p/1", full_picture: cdn("landscape"), attachments: { data: [{ media_type: "photo" }] } },
  { id: "page_2", message: LONG_TEXT + editSuffix, created_time: "2026-09-30T10:00:00+0000", permalink_url: "https://www.facebook.com/p/2" },
  {
    id: "page_3",
    message: "アルバム投稿",
    created_time: "2026-09-29T10:00:00+0000",
    permalink_url: "https://www.facebook.com/p/3",
    full_picture: cdn("portrait"),
    attachments: { data: [{ media_type: "album", subattachments: { data: [{}, {}, {}] } }] },
  },
  { id: "page_4", message: "画像が取得できない投稿", created_time: "2026-09-28T10:00:00+0000", permalink_url: "https://www.facebook.com/p/4", full_picture: cdn("missing") },
  // 同じ投稿がAPIから重複して返ってきた場合
  { id: "page_1", message: "📣 看板を設置しました！\n\n#延岡", created_time: "2026-10-01T10:00:00+0000", permalink_url: "https://www.facebook.com/p/1", full_picture: cdn("landscape") },
];

const threadsPosts = () => [
  {
    id: "th_1",
    media_type: "CAROUSEL_ALBUM",
    text: "カルーセル（先頭が動画）",
    permalink: "https://www.threads.net/@x/post/1",
    timestamp: "2026-10-02T09:00:00+0000",
    children: { data: [{ media_type: "VIDEO", media_url: "https://scontent.cdninstagram.com/v/clip.mp4", thumbnail_url: "https://scontent.cdninstagram.com/v/square.jpg?oe=1" }, { media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/v/landscape.jpg" }] },
  },
  { id: "th_2", media_type: "VIDEO", text: "サムネイルの無い動画", permalink: "https://www.threads.net/@x/post/2", timestamp: "2026-10-02T08:00:00+0000", media_url: "https://scontent.cdninstagram.com/v/video.mp4" },
  { id: "th_3", media_type: "TEXT_POST", text: "テキストだけの投稿です。", permalink: "https://www.threads.net/@x/post/3", timestamp: "2026-10-02T07:00:00+0000" },
];

// 偽のYouTube Data API（アップロード動画の一覧）
let youtubeTitle = "活動報告動画";
const youtubeItems = () => [
  { snippet: { title: youtubeTitle, description: "説明", channelTitle: "延岡を動かす会", thumbnails: { high: { url: "https://i.ytimg.com/vi/v1/hqdefault.jpg" } } }, contentDetails: { videoId: "v1", videoPublishedAt: "2026-12-01T00:00:00Z" } },
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const graphError = () => json({ error: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190, error_subcode: 463 } }, 400);

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/published_posts")) return facebookMode === "ok" ? json({ data: facebookPosts() }) : graphError();
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/media")) return instagramMode === "ok" ? json({ data: [] }) : graphError();
  if (url.hostname === "graph.threads.net") return threadsMode === "ok" ? json({ data: threadsPosts() }) : graphError();
  if (url.hostname === "www.googleapis.com") return json({ items: youtubeItems() });
  imageFetches.push(url.pathname);
  const images: Record<string, Buffer> = { landscape, portrait, square };
  const name = url.pathname.split("/").pop()!.replace(/\.(jpg|mp4)$/, "").replace(/~.*$/, "");
  if (url.pathname.endsWith(".mp4")) return new Response("video", { headers: { "Content-Type": "video/mp4" } });
  const bytes = images[name];
  if (!bytes) return new Response("forbidden", { status: 403 });
  return new Response(bytes, { headers: { "Content-Type": "image/jpeg", "Content-Length": String(bytes.byteLength) } });
}) as typeof fetch;

const kv = new MemoryKV();
const env = {
  SOCIAL_POSTS_KV: kv as unknown as KVNamespace,
  FACEBOOK_PAGE_ID: "123",
  INSTAGRAM_USER_ID: "456",
  META_ACCESS_TOKEN: "TOKEN_SHOULD_NEVER_APPEAR_1234567890",
  THREADS_USER_ID: "789",
  THREADS_ACCESS_TOKEN: "THREADS_TOKEN_SHOULD_NEVER_APPEAR_123",
  SOCIAL_CRON_SECRET: "cron-secret-for-test",
} satisfies Partial<SocialSyncEnv> as SocialSyncEnv;

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    console.error(`✗ ${name}`);
    throw err;
  }
}

const silence = <T>(fn: () => Promise<T>) => {
  const warn = console.warn;
  const error = console.error;
  console.warn = () => {};
  console.error = () => {};
  return fn().finally(() => {
    console.warn = warn;
    console.error = error;
  });
};

// 同期の時刻（テスト用の時計）。KVの書き込みは「前回の書き込みから10分・30分」で判定するため、
// 既定では1回の同期ごとに11分進める（定期同期の間隔をまとめて進めたことに相当）。
let clock = Date.now();
const sync = (advanceMinutes = 11) => runSocialSync(env, { now: () => (clock += advanceMinutes * 60_000) });
const syncState = async () => (await readFeedState(env)).sync;

// ---- 1回目の同期 ----
const first = await silence(() => sync());
const byId = (id: string) => first.posts.find((p) => p.id === id)!;

await test("Instagramの取得失敗がFacebook・Threadsへ波及しない（SNSごとの障害分離）", () => {
  assert.equal(first.ok, true);
  assert.deepEqual(first.status, { facebook: "ok", instagram: "error", threads: "ok" });
});

await test("同じ投稿の重複登録を防ぐ", () => {
  assert.equal(first.posts.filter((p) => p.id === "page_1").length, 1);
  assert.equal(first.posts.length, 7);
});

await test("画像あり投稿：画像をKVへ保存し、自社ドメインのURLで配信する", () => {
  const post = byId("page_1");
  assert.match(post.localImage!.src, /^\/api\/social-image\?k=facebook_page_1_[0-9a-f]{8}$/);
  assert.deepEqual([post.localImage!.width, post.localImage!.height], [720, 480]);
});

await test("画像なし投稿・長文・URL・絵文字を含む投稿", () => {
  const post = byId("page_2");
  assert.equal(post.localImage, null);
  assert.equal(post.description, LONG_TEXT);
  assert.ok(post.title.length <= 43);
  assert.ok(post.description.includes("🎉😊📣") && post.description.includes("https://example.com/"));
  assert.equal(byId("th_3").localImage, null);
});

await test("複数画像投稿：先頭画像と枚数（縦長画像の寸法も取得）", () => {
  const album = byId("page_3");
  assert.equal(album.mediaCount, 3);
  assert.deepEqual([album.localImage!.width, album.localImage!.height], [540, 720]);
  const carousel = byId("th_1");
  assert.equal(carousel.mediaCount, 2);
  assert.match(carousel.localImage!.src, /threads_th_1_/);
});

await test("動画のmp4を画像として扱わない（サムネイルが無い動画は画像なし）", () => {
  assert.equal(byId("th_2").localImage, null);
  assert.ok(!imageFetches.some((p) => p.endsWith(".mp4")));
});

await test("画像取得失敗（403）の投稿は画像なしとして表示し、他の投稿は正常", () => {
  assert.equal(byId("page_4").localImage, null);
  assert.equal(first.imagesFailed, 1);
  assert.equal(first.imagesDownloaded, 3);
});

await test("公開APIにSNS側の期限付きURL・トークンが含まれない", async () => {
  const feed = await getSocialFeed(env);
  const text = JSON.stringify(feed);
  for (const forbidden of ["fbcdn.net", "cdninstagram.com", "oe=", "SECRETISH", "TOKEN_SHOULD_NEVER_APPEAR", "imageSource"]) {
    assert.ok(!text.includes(forbidden), `公開APIに ${forbidden} が含まれている`);
  }
  assert.equal(feed.posts.length, 7);
  assert.equal(feed.fetchFailed, false);
  assert.ok(feed.updatedAt && feed.checkedAt);
});

// ---- 2回目（内容に変化なし） ----
await test("変化が無ければ投稿一覧も実行状況も書き込まず（30分未満）、保存済み画像も再ダウンロードしない", async () => {
  kv.puts = [];
  const before = imageFetches.length;
  const second = await silence(() => sync());
  assert.equal(second.changed, false);
  assert.deepEqual(kv.puts, [], "KVへの書き込みは0回");
  assert.equal(second.persisted, "none");
  assert.equal(second.writeReason, "unchanged");
  assert.equal(first.persisted, "cache", "初回は投稿一覧と同期の記録を1回で書き込む");
  // 取得に失敗した page_4 の画像だけは次回も取得を試みる
  assert.deepEqual(imageFetches.slice(before), ["/v/t39/missing.jpg"]);
});

// ---- Facebookだけ失敗 ----
await test("Facebook取得失敗時は直前の投稿と保存済み画像を引き継ぎ（last known good）、Threadsは更新される", async () => {
  facebookMode = "error";
  const before = imageFetches.length;
  const third = await silence(() => sync());
  assert.ok(third.persisted !== "none", "取得の成否が変わったので記録する");
  assert.equal(third.status.facebook, "error");
  assert.equal(third.status.threads, "ok");
  const carried = third.posts.find((p) => p.id === "page_1")!;
  assert.match(carried.localImage!.src, /facebook_page_1_/);
  assert.equal(imageFetches.length, before, "引き継いだ投稿の期限切れURLを再取得していない");
});

await test("トークン期限切れ（エラー190・463）を判定し、SNSごとに失敗・成功日時を記録する（秘密情報は保存しない）", async () => {
  const heartbeat = (await syncState())!;
  const fb = heartbeat.platforms!.facebook!;
  assert.equal(fb.errorKind, "token_expired");
  assert.equal(fb.lastFailureAt, heartbeat.checkedAt);
  assert.equal(fb.failingSince, heartbeat.checkedAt);
  assert.ok(fb.lastSuccessAt && fb.lastSuccessAt <= heartbeat.checkedAt, "最後に成功した日時は前回の成功のまま");
  assert.equal(heartbeat.platforms!.threads!.errorKind, null);
  assert.equal(heartbeat.platforms!.threads!.lastSuccessAt, heartbeat.checkedAt);
  const stored = JSON.stringify([...kv.store.values()].map((e) => e.value).filter((v) => typeof v === "string"));
  assert.ok(!stored.includes("Session has expired") && !stored.includes("TOKEN_SHOULD_NEVER_APPEAR"));
});

await test("失敗が続いても、失敗の開始日時は最初の失敗のまま", async () => {
  const since = (await syncState())!.platforms!.facebook!.failingSince;
  // 失敗の種類が変わらない間は30分ごとに記録し直す
  const result = await silence(() => sync(31));
  const fb = (await syncState())!.platforms!.facebook!;
  assert.equal(fb.failingSince, since);
  assert.equal(fb.lastFailureAt, result.checkedAt);
  assert.equal(summarizeForLog(result).facebookErrorKind, "token_expired");
});

await test("トークン更新後は、既存の取得処理だけで自動復旧する（状態・記録が正常に戻る）", async () => {
  facebookMode = "ok";
  const result = await silence(() => sync());
  assert.equal(result.status.facebook, "ok");
  assert.ok(result.posts.some((p) => p.id === "page_1"));
  const fb = (await syncState())!.platforms!.facebook!;
  assert.deepEqual([fb.errorKind, fb.failingSince, fb.lastSuccessAt], [null, null, result.checkedAt]);
  assert.ok(fb.lastFailureAt && fb.lastFailureAt <= result.checkedAt, "最後の失敗日時は記録として残る（同じミリ秒に実行されても失敗しないよう <= で比べる）");
  facebookMode = "error";
});

await test("エラーの種類の判定（エラーコードだけで判定する）", () => {
  const e = (code: number, sns = "facebook") => `${sns}_api_error:${JSON.stringify({ httpStatus: 400, type: "OAuthException", code, subcode: null, message: "x" })}`;
  assert.equal(classifySyncError(e(190)), "token_expired");
  assert.equal(classifySyncError(e(190, "threads")), "token_expired");
  assert.equal(classifySyncError(e(10)), "permission_denied");
  assert.equal(classifySyncError(e(200)), "permission_denied");
  assert.equal(classifySyncError(e(4)), "rate_limited");
  assert.equal(classifySyncError(e(613)), "rate_limited");
  assert.equal(classifySyncError(e(1)), "api_error");
  assert.equal(classifySyncError("fetch failed"), "network_error");
  assert.equal(classifySyncError("facebook_api_error:{broken"), "network_error");
});

// ---- 全SNS失敗 ----
await test("全SNSが失敗しても保存済みの投稿は消えず、fetchFailedになる", async () => {
  threadsMode = "error";
  kv.puts = [];
  const result = await silence(() => sync());
  assert.equal(result.ok, false);
  assert.equal(result.skippedReason, "all_platforms_failed");
  assert.ok(!kv.puts.includes("social-posts:cache:v1"));
  const feed = await getSocialFeed(env);
  assert.equal(feed.posts.length, 7);
  assert.equal(feed.fetchFailed, true);
});

// ---- 画像配信エンドポイント ----
const callImage = (k: string) =>
  socialImageGet({ request: new Request(`https://example.com/api/social-image?k=${k}`), env } as unknown as Parameters<PagesFunction<SocialSyncEnv>>[0]);

await test("/api/social-image：保存済み画像を長期キャッシュ付きで返す", async () => {
  const k = byId("page_1").localImage!.src.split("k=")[1];
  const res = await callImage(k);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal((await res.arrayBuffer()).byteLength, landscape.byteLength);
});

await test("/api/social-image：不正・未保存のIDは404（任意URLのプロキシにならない）", async () => {
  assert.equal((await callImage("facebook_page_9_0000abcd")).status, 404);
  assert.equal((await callImage(encodeURIComponent("https://evil.example/x.jpg"))).status, 404);
  assert.equal((await callImage("../../etc")).status, 404);
});

await test("/api/admin/sync-social-posts：秘密キーが無い・違う場合は401", async () => {
  const call = (auth?: string) =>
    adminSyncPost({
      request: new Request("https://example.com/api/admin/sync-social-posts", { method: "POST", headers: auth ? { Authorization: auth } : {} }),
      env,
    } as unknown as Parameters<PagesFunction<SocialSyncEnv>>[0]);
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer wrong")).status, 401);
  const ok = await silence(() => call("Bearer cron-secret-for-test"));
  assert.equal(ok.status, 200);
  const body = await ok.text();
  assert.ok(!body.includes("TOKEN_SHOULD_NEVER_APPEAR") && !body.includes("Session has expired"));
});

await test("画像サイズの読み取り（JPEG横長・縦長・正方形、PNG）", () => {
  assert.deepEqual(readImageSize(new Uint8Array(landscape)), { width: 720, height: 480 });
  assert.deepEqual(readImageSize(new Uint8Array(portrait)), { width: 540, height: 720 });
  assert.deepEqual(readImageSize(new Uint8Array(square)), { width: 600, height: 600 });
  assert.deepEqual(readImageSize(new Uint8Array(png)), { width: 320, height: 200 });
});

// ---- KVの書き込み回数の抑制（Cloudflare 無料プラン：アカウント全体で1日1,000回） ----

const okStatus = { facebook: "ok", instagram: "not_configured", threads: "not_configured" } as const;
const T0 = Date.parse("2026-12-11T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const savedSync: SocialSyncHeartbeat = {
  checkedAt: iso(T0),
  lastSuccessAt: iso(T0),
  status: { ...okStatus },
  platforms: { facebook: { lastSuccessAt: iso(T0), lastFailureAt: null, errorKind: null, failingSince: null } },
};
const failingSync = (at: number): SocialSyncHeartbeat => ({
  checkedAt: iso(at),
  lastSuccessAt: iso(T0),
  status: { ...okStatus, facebook: "error" },
  platforms: { facebook: { lastSuccessAt: iso(T0), lastFailureAt: iso(at), errorKind: "network_error", failingSince: iso(at) } },
});
const plan = (minutes: number, over: Partial<Parameters<typeof planSyncWrites>[0]> = {}) => {
  const nowMs = T0 + minutes * 60_000;
  return planSyncWrites({
    nowMs,
    hasPreviousCache: true,
    contentChanged: false,
    newPostAdded: false,
    imagesDownloaded: 0,
    previousSync: savedSync,
    nextSync: { ...savedSync, checkedAt: iso(nowMs), lastSuccessAt: iso(nowMs) },
    ...over,
  });
};

await test("書き込みの判定：変化が無ければ30分ごと、成否の変化・本文の編集は10分空けて、新しい投稿・画像はすぐ", () => {
  assert.equal(SYNC_STATE_REFRESH_MS, 30 * 60_000);
  assert.equal(MIN_SYNC_WRITE_INTERVAL_MS, 10 * 60_000);
  assert.deepEqual(plan(3), { cache: false, heartbeat: false, reason: "unchanged" }, "最終成功日時が進んだだけでは書き込まない");
  assert.deepEqual(plan(27), { cache: false, heartbeat: false, reason: "unchanged" });
  assert.deepEqual(plan(30), { cache: false, heartbeat: true, reason: "refresh" });
  assert.deepEqual(plan(3, { nextSync: failingSync(T0 + 3 * 60_000) }), { cache: false, heartbeat: false, reason: "throttled" });
  assert.deepEqual(plan(12, { nextSync: failingSync(T0 + 12 * 60_000) }), { cache: false, heartbeat: true, reason: "status_changed" });
  assert.deepEqual(plan(3, { contentChanged: true }), { cache: false, heartbeat: false, reason: "throttled" }, "本文の編集は10分空ける");
  assert.deepEqual(plan(12, { contentChanged: true }), { cache: true, heartbeat: false, reason: "content_changed" });
  assert.deepEqual(plan(1, { contentChanged: true, newPostAdded: true }), { cache: true, heartbeat: false, reason: "new_posts" });
  assert.deepEqual(plan(1, { contentChanged: true, imagesDownloaded: 1 }), { cache: true, heartbeat: false, reason: "images_saved" });
  assert.deepEqual(plan(1, { contentChanged: true, hasPreviousCache: false }), { cache: true, heartbeat: false, reason: "first_cache" });
  assert.deepEqual(plan(1, { previousSync: null }), { cache: false, heartbeat: true, reason: "first_heartbeat" });
  assert.deepEqual(plan(-60), { cache: false, heartbeat: true, reason: "refresh" }, "保存済みの日時が未来（時計のずれ）でも書き込みが止まり続けない");
});

/** 3分ごとの定期同期を1日分（480回）実行し、画像以外のKVへの書き込み回数を数える */
async function simulateDay(each: (run: number) => void): Promise<number> {
  const dayKv = new MemoryKV();
  const dayEnv = { ...env, SOCIAL_POSTS_KV: dayKv as unknown as KVNamespace };
  let now = T0;
  for (let run = 0; run < 480; run++) {
    each(run);
    now += 3 * 60_000;
    await silence(() => runSocialSync(dayEnv, { now: () => now }));
  }
  return dayKv.puts.filter((key) => !key.startsWith("social-image:")).length;
}

await test("3分ごとの同期1日分（480回）：変化が無い日は約48回、本文の編集・取得の成否が毎回変わる日でも約120回の書き込み", async () => {
  const saved = { facebookMode, instagramMode, threadsMode };
  [facebookMode, instagramMode, threadsMode] = ["ok", "error", "ok"];
  // 以前は毎回実行状況を書き込んでいた（480回＋投稿一覧の変化分）
  const quiet = await simulateDay(() => {});
  assert.ok(quiet >= 40 && quiet <= 49, `変化が無い日：${quiet}回`);
  const edited = await simulateDay((run) => (editSuffix = `（編集${run}）`));
  editSuffix = "";
  assert.ok(edited <= 145, `本文が毎回変わる日：${edited}回`);
  const flapping = await simulateDay((run) => (facebookMode = run % 2 === 0 ? "ok" : "error"));
  assert.ok(flapping <= 145, `取得の成否が毎回変わる日：${flapping}回`);
  console.log(`  （1日の書き込み回数：変化なし ${quiet}回／本文が毎回変わる ${edited}回／取得の成否が毎回変わる ${flapping}回。以前は480回以上）`);
  [facebookMode, instagramMode, threadsMode] = [saved.facebookMode, saved.instagramMode, saved.threadsMode];
});

await test("新しい投稿は前回の書き込みから10分たっていなくても、すぐ保存する", async () => {
  const saved = { facebookMode, instagramMode, threadsMode };
  [facebookMode, instagramMode, threadsMode] = ["ok", "error", "ok"];
  const freshKv = new MemoryKV();
  const freshEnv = { ...env, SOCIAL_POSTS_KV: freshKv as unknown as KVNamespace };
  let now = T0;
  await silence(() => runSocialSync(freshEnv, { now: () => now }));
  extraFacebookPosts = [{ id: "page_new", message: "新しい投稿", created_time: "2026-10-05T10:00:00+0000", permalink_url: "https://www.facebook.com/p/new" }];
  now += 3 * 60_000;
  const result = await silence(() => runSocialSync(freshEnv, { now: () => now }));
  extraFacebookPosts = [];
  assert.equal(result.writeReason, "new_posts");
  const feed = await getSocialFeed(freshEnv);
  assert.ok(feed.posts.some((p) => p.id === "page_new"));
  assert.equal(feed.checkedAt, iso(now), "投稿一覧と一緒に保存した同期の記録を使う");
  [facebookMode, instagramMode, threadsMode] = [saved.facebookMode, saved.instagramMode, saved.threadsMode];
});

await test("画像配信サーバー名だけが変わった画像は、再ダウンロード・再保存しない", async () => {
  const saved = { facebookMode, instagramMode, threadsMode };
  [facebookMode, instagramMode, threadsMode] = ["ok", "error", "ok"];
  const hostKv = new MemoryKV();
  const hostEnv = { ...env, SOCIAL_POSTS_KV: hostKv as unknown as KVNamespace };
  let now = T0;
  const before = await silence(() => runSocialSync(hostEnv, { now: () => now }));
  cdnHost = "scontent-nrt1-2.xx.fbcdn.net";
  hostKv.puts = [];
  const fetchesBefore = imageFetches.length;
  now += 31 * 60_000;
  const after = await silence(() => runSocialSync(hostEnv, { now: () => now }));
  cdnHost = "scontent-nrt1-1.xx.fbcdn.net";
  assert.equal(after.imagesDownloaded, 0);
  assert.equal(after.changed, false);
  assert.deepEqual(imageFetches.slice(fetchesBefore), ["/v/t39/missing.jpg"], "取得に失敗していた画像だけ再試行する");
  assert.deepEqual(hostKv.puts, ["social-posts:heartbeat:v1"], "30分ごとの実行状況だけを書き込む");
  assert.equal(after.posts.find((p) => p.id === "page_1")!.localImage!.src, before.posts.find((p) => p.id === "page_1")!.localImage!.src);
  [facebookMode, instagramMode, threadsMode] = [saved.facebookMode, saved.instagramMode, saved.threadsMode];
});

await test("画像URLのファイル名まで揺れても、同じ投稿の画像を保存し直すのは24時間に1回まで", async () => {
  assert.equal(sameImageSource("a.fbcdn.net/v/t39.30808-6/123_n.jpg", "b.fbcdn.net/v/t39.30808-1/123_n.jpg"), true);
  assert.equal(sameImageSource("a.fbcdn.net/v/t39/123_n.jpg", "a.fbcdn.net/v/t39/456_n.jpg"), false);
  assert.equal(sameImageSource(null, "a.fbcdn.net/v/t39/123_n.jpg"), false);
  const saved = { facebookMode, instagramMode, threadsMode };
  [facebookMode, instagramMode, threadsMode] = ["ok", "error", "ok"];
  const churnKv = new MemoryKV();
  const churnEnv = { ...env, SOCIAL_POSTS_KV: churnKv as unknown as KVNamespace };
  let now = T0;
  const imagePuts = () => churnKv.puts.filter((k) => k.startsWith("social-image:")).length;
  await silence(() => runSocialSync(churnEnv, { now: () => now }));
  const initial = imagePuts();
  // 3分ごとに2通りのURLが入れ替わる（2026-12-11 に本番で見られた状態）
  for (let run = 1; run <= 20; run++) {
    cdnVariant = run % 2 === 1 ? "~b" : "";
    now += 3 * 60_000;
    const r = await silence(() => runSocialSync(churnEnv, { now: () => now }));
    assert.equal(r.imagesDownloaded, 0, `${run}回目：保存し直さない`);
    assert.equal(r.changed, false);
  }
  assert.equal(imagePuts(), initial);
  // 24時間たつと、変わったURLの画像を1回だけ保存し直す（本当に差し替えられた画像も翌日には反映される）
  cdnVariant = "~b";
  now = T0 + IMAGE_RESAVE_MIN_INTERVAL_MS + 60_000;
  const resaved = await silence(() => runSocialSync(churnEnv, { now: () => now }));
  assert.equal(resaved.imagesDownloaded, 2, "URLが変わったFacebookの2枚だけ");
  assert.equal(resaved.writeReason, "images_saved");
  cdnVariant = "";
  now += 3 * 60_000;
  assert.equal((await silence(() => runSocialSync(churnEnv, { now: () => now }))).imagesDownloaded, 0);
  [facebookMode, instagramMode, threadsMode] = [saved.facebookMode, saved.instagramMode, saved.threadsMode];
});

await test("KVの書き込み上限に達しても同期は失敗せず、保存済みの投稿を表示し続ける。上限が戻れば自動で保存される", async () => {
  const saved = { facebookMode, instagramMode, threadsMode };
  [facebookMode, instagramMode, threadsMode] = ["ok", "error", "ok"];
  const limitKv = new MemoryKV();
  const limitEnv = { ...env, SOCIAL_POSTS_KV: limitKv as unknown as KVNamespace };
  let now = T0;
  await silence(() => runSocialSync(limitEnv, { now: () => now }));
  const postsBefore = (await getSocialFeed(limitEnv)).posts.length;

  limitKv.failPuts = true;
  extraFacebookPosts = [{ id: "page_limit", message: "上限中の新しい投稿", created_time: "2026-10-06T10:00:00+0000", permalink_url: "https://www.facebook.com/p/limit", full_picture: cdn("square") }];
  now += 3 * 60_000;
  const failed = await silence(() => runSocialSync(limitEnv, { now: () => now }));
  assert.equal(failed.ok, true, "SNSからの取得は成功として扱う");
  assert.equal(failed.kvWriteFailed, true);
  assert.equal(failed.persisted, "none");
  assert.equal(summarizeForLog(failed).kvWriteFailed, true);
  const feed = await getSocialFeed(limitEnv);
  assert.equal(feed.posts.length, postsBefore, "保存済みの投稿をそのまま表示する");

  // 同期API（定期実行Worker）も500にならない
  const res = await silence(() =>
    adminSyncPost({
      request: new Request("https://example.com/api/admin/sync-social-posts", { method: "POST", headers: { Authorization: "Bearer cron-secret-for-test" } }),
      env: limitEnv,
    } as unknown as Parameters<PagesFunction<SocialSyncEnv>>[0]),
  );
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { kvWriteFailed: boolean }).kvWriteFailed, true);

  limitKv.failPuts = false;
  now += 3 * 60_000;
  const recovered = await silence(() => runSocialSync(limitEnv, { now: () => now }));
  extraFacebookPosts = [];
  assert.equal(recovered.kvWriteFailed, false);
  assert.equal(recovered.persisted, "cache");
  assert.ok((await getSocialFeed(limitEnv)).posts.some((p) => p.id === "page_limit" && p.localImage));
  [facebookMode, instagramMode, threadsMode] = [saved.facebookMode, saved.instagramMode, saved.threadsMode];
});

await test("公開APIの stale：同期の記録が60分より古いときだけ「古い」（30分ごとの保存では古いと判定しない）", async () => {
  const staleKv = new MemoryKV();
  const staleEnv = { ...env, SOCIAL_POSTS_KV: staleKv as unknown as KVNamespace };
  const at = (minutesAgo: number) => {
    const ms = Date.now() - minutesAgo * 60_000;
    return { ...savedSync, checkedAt: iso(ms), lastSuccessAt: iso(ms) };
  };
  const recentSync = at(35);
  await staleKv.put("social-posts:cache:v1", JSON.stringify({ posts: [], updatedAt: iso(Date.now()), status: okStatus, sync: recentSync }));
  const recent = await getSocialFeed(staleEnv);
  assert.equal(recent.stale, false);
  assert.equal(recent.checkedAt, recentSync.checkedAt, "投稿一覧と一緒に保存した記録を使う");
  await staleKv.put("social-posts:heartbeat:v1", JSON.stringify(at(SYNC_STALE_AFTER_MS / 60_000 + 5)));
  await staleKv.put("social-posts:cache:v1", JSON.stringify({ posts: [], updatedAt: iso(Date.now()), status: okStatus, sync: at(SYNC_STALE_AFTER_MS / 60_000 + 1) }));
  const old = await getSocialFeed(staleEnv);
  assert.equal(old.stale, true);
  // 公開APIの形は変えない
  assert.deepEqual(Object.keys(old).sort(), ["checkedAt", "fetchFailed", "posts", "stale", "status", "updatedAt"]);
});

await test("YouTube：動画一覧が変わらなければ6時間はKVへ書き込まない。変わればすぐ書き込む。書き込み失敗でも取得結果を返す", async () => {
  const ytKv = new MemoryKV();
  const ytEnv = { ...env, SOCIAL_POSTS_KV: ytKv as unknown as KVNamespace, YOUTUBE_API_KEY: "yt-key", YOUTUBE_UPLOADS_PLAYLIST_ID: "UUxxxx" } as SocialSyncEnv;
  let now = T0;
  const first = await runYoutubeSync(ytEnv, { now: () => now });
  assert.equal(first.written, true);
  now += 60 * 60_000;
  const same = await runYoutubeSync(ytEnv, { now: () => now });
  assert.deepEqual([same.ok, same.written, same.updatedAt], [true, false, first.updatedAt]);
  youtubeTitle = "新しい動画のタイトル";
  now += 60 * 60_000;
  const changed = await runYoutubeSync(ytEnv, { now: () => now });
  assert.equal(changed.written, true);
  now += YOUTUBE_REWRITE_UNCHANGED_MS;
  ytKv.failPuts = true;
  const failed = await silence(() => runYoutubeSync(ytEnv, { now: () => now }));
  assert.deepEqual([failed.ok, failed.written, failed.kvWriteFailed, failed.error], [true, false, true, null]);
  assert.equal(failed.videos[0].title, "新しい動画のタイトル");
  assert.equal(ytKv.puts.filter((k) => k === "youtube-feed:cache:v1").length, 2);
  youtubeTitle = "活動報告動画";
});

console.log(`\n${passed}件のテストに合格しました。`);
