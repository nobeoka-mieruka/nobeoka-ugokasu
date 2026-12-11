import type { PlatformSyncStatus, SocialFeedStatus, SocialPost } from "../src/types/social";
import type { SocialSyncEnv } from "./env";
import { fetchFacebookPosts, fetchInstagramMedia } from "./metaClient";
import { fetchThreadsPosts } from "./threadsClient";
import { normalizeFacebookPost, normalizeInstagramMedia, normalizeThreadsPost } from "./normalize";
import { MIN_SYNC_WRITE_INTERVAL_MS, postsSignature, readFeedState, SYNC_STATE_REFRESH_MS, writeCache, writeHeartbeat } from "./kv";
import type { PlatformSyncRecord, SocialSyncHeartbeat, SyncErrorKind } from "./kv";
import { mirrorPostImages } from "./socialImages";

// プラットフォームごとの取得件数（既定6件）。SOCIAL_POST_LIMITで上書き可能。
// Facebook・Instagram・Threadsそれぞれ最大この件数まで取得するため、合算後の最大件数は
// この3倍（既定18件）になる。
const DEFAULT_POST_LIMIT = 6;

function parseLimit(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_POST_LIMIT;
}

/**
 * 同一投稿の重複を防ぐ。同じSNSの同じ投稿ID、または同じpermalinkのものは
 * 先に現れた1件（＝今回新しく取得した方）だけを残す。
 */
export function dedupePosts(posts: SocialPost[]): SocialPost[] {
  const seen = new Set<string>();
  const result: SocialPost[] = [];
  for (const post of posts) {
    const idKey = `id:${post.platform}:${post.id}`;
    const linkKey = post.permalink ? `link:${post.permalink}` : null;
    if (seen.has(idKey) || (linkKey && seen.has(linkKey))) continue;
    seen.add(idKey);
    if (linkKey) seen.add(linkKey);
    result.push(post);
  }
  return result;
}

type PlatformOutcome = { attempted: boolean; posts: SocialPost[]; error: string | null };

/**
 * 取得失敗のエラー（metaClient・threadsClient が投げる "<sns>_api_error:{...}"）から種類を判定する。
 * エラーメッセージの本文は使わず、Meta Graph API のエラーコードだけで判定する。
 */
export function classifySyncError(message: string): SyncErrorKind {
  const match = /^[a-z]+_api_error:(\{.*\})$/s.exec(message);
  if (!match) return "network_error";
  let code: number | null = null;
  try {
    const detail = JSON.parse(match[1]) as { code?: unknown };
    code = typeof detail.code === "number" ? detail.code : null;
  } catch {
    return "api_error";
  }
  // 190: アクセストークンの期限切れ・無効（サブコード463=期限切れ、460=パスワード変更、467=無効など）／102: セッション無効
  if (code === 190 || code === 102) return "token_expired";
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) return "permission_denied";
  if (code === 4 || code === 17 || code === 32 || code === 613) return "rate_limited";
  return "api_error";
}

/**
 * SNSごとの取得記録を更新する。
 * 記録が無い（この項目を追加する前の）場合、そのSNSだけが連携対象なら、全体の最終成功日時をそのSNSの最終成功日時とみなす。
 */
function nextPlatformRecord(
  previous: PlatformSyncRecord | undefined,
  outcome: PlatformOutcome,
  checkedAt: string,
  seedLastSuccessAt: string | null,
): PlatformSyncRecord | undefined {
  if (!outcome.attempted) return previous;
  const base: PlatformSyncRecord = previous ?? { lastSuccessAt: seedLastSuccessAt, lastFailureAt: null, errorKind: null, failingSince: null };
  if (outcome.error === null) return { lastSuccessAt: checkedAt, lastFailureAt: base.lastFailureAt, errorKind: null, failingSince: null };
  return {
    lastSuccessAt: base.lastSuccessAt,
    lastFailureAt: checkedAt,
    errorKind: classifySyncError(outcome.error),
    failingSince: base.failingSince ?? checkedAt,
  };
}

function nextPlatformRecords(
  previous: SocialSyncHeartbeat | null,
  outcomes: Record<keyof SocialFeedStatus, PlatformOutcome>,
  checkedAt: string,
): SocialSyncHeartbeat["platforms"] {
  const attemptedCount = Object.values(outcomes).filter((o) => o.attempted).length;
  const seed = attemptedCount === 1 ? (previous?.lastSuccessAt ?? null) : null;
  const result: NonNullable<SocialSyncHeartbeat["platforms"]> = {};
  for (const platform of ["facebook", "instagram", "threads"] as const) {
    const record = nextPlatformRecord(previous?.platforms?.[platform], outcomes[platform], checkedAt, seed);
    if (record) result[platform] = record;
  }
  return result;
}

/** 1つのSNSの取得を実行する。例外はここで受け止め、他のSNSの処理へ影響させない */
async function fetchPlatform(enabled: boolean, run: () => Promise<SocialPost[]>): Promise<PlatformOutcome> {
  if (!enabled) return { attempted: false, posts: [], error: null };
  try {
    return { attempted: true, posts: await run(), error: null };
  } catch (err) {
    return { attempted: true, posts: [], error: err instanceof Error ? err.message : "unknown_error" };
  }
}

export interface SocialSyncResult {
  ok: boolean;
  /** 表示に使うべき投稿一覧。成功時は新規取得分、全滅時は直前のキャッシュのフォールバック */
  posts: SocialPost[];
  status: SocialFeedStatus;
  /** 最後にいずれかのSNSから取得が成功した日時（ISO 8601）。一度も成功していない場合はnull */
  updatedAt: string | null;
  /** 今回の同期を実行した日時 */
  checkedAt: string;
  /** 投稿一覧（本文・画像を含む）が前回から変化したか */
  changed: boolean;
  facebookFetched: number;
  instagramFetched: number;
  threadsFetched: number;
  savedCount: number;
  imagesDownloaded: number;
  imagesFailed: number;
  facebookError: string | null;
  instagramError: string | null;
  threadsError: string | null;
  skippedReason?: string;
  /** 今回KVへ書き込んだもの（"cache"＝投稿一覧と同期の記録、"heartbeat"＝同期の記録だけ、"none"＝書き込みなし） */
  persisted: "cache" | "heartbeat" | "none";
  /** 書き込んだ・見送った理由（ログ・動作確認用） */
  writeReason: SyncWriteReason;
  /** KVへの書き込みに失敗したか（1日の書き込み上限に達した場合など）。保存済みの投稿はそのまま表示され続ける */
  kvWriteFailed: boolean;
}

export type SyncWriteReason =
  | "first_cache"
  | "new_posts"
  | "images_saved"
  | "content_changed"
  | "first_heartbeat"
  | "status_changed"
  | "refresh"
  | "unchanged"
  | "throttled";

export interface SyncWritePlan {
  /** 投稿一覧（同期の記録を含む）を書き込む */
  cache: boolean;
  /** 同期の記録（heartbeat）だけを書き込む */
  heartbeat: boolean;
  reason: SyncWriteReason;
}

export interface SyncWritePlanInput {
  nowMs: number;
  hasPreviousCache: boolean;
  /** 投稿一覧の署名が、保存済みのものから変わったか */
  contentChanged: boolean;
  /** 保存済みに無い投稿IDが含まれるか（新しい投稿） */
  newPostAdded: boolean;
  /** 今回KVへ保存した画像の数（投稿一覧を書き込まないと、次回また保存し直すことになる） */
  imagesDownloaded: number;
  /** 最後に保存された同期の記録 */
  previousSync: SocialSyncHeartbeat | null;
  /** 今回の同期の記録 */
  nextSync: SocialSyncHeartbeat;
}

function timeOf(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** 画面・判定に影響する変化（取得の成否・失敗の種類）。最終成功日時が進んだだけなら変化とみなさない */
export function syncStatusChanged(previous: SocialSyncHeartbeat | null, next: SocialSyncHeartbeat): boolean {
  if (!previous) return true;
  if (statusChanged(previous.status, next.status)) return true;
  for (const platform of ["facebook", "instagram", "threads"] as const) {
    const a = previous.platforms?.[platform]?.errorKind ?? null;
    const b = next.platforms?.[platform]?.errorKind ?? null;
    if (a !== b) return true;
  }
  return false;
}

/**
 * 今回の同期でKVへ何を書き込むかを決める（KVの書き込み回数を抑えるための中心となる判定）。
 * ・投稿一覧が変わった：初回・新しい投稿・画像を保存した回はすぐ書き込む。本文の編集などは前回の書き込みから10分以上空ける
 * ・投稿一覧が変わらない：取得の成否が変わったら（10分以上空けて）、または前回の書き込みから30分たったら、同期の記録だけを書き込む
 * 投稿一覧を書き込む回は同期の記録も同じ値に含めるため、1回の同期での書き込みは最大1回（画像を除く）。
 */
export function planSyncWrites(input: SyncWritePlanInput): SyncWritePlan {
  const last = timeOf(input.previousSync?.checkedAt);
  // 保存済みの日時が未来（時計のずれ）なら、間隔が空いたものとして扱う（書き込みが止まり続けないように）
  const sinceLast = last > input.nowMs ? Number.POSITIVE_INFINITY : input.nowMs - last;
  const intervalElapsed = sinceLast >= MIN_SYNC_WRITE_INTERVAL_MS;

  if (input.contentChanged) {
    if (!input.hasPreviousCache) return { cache: true, heartbeat: false, reason: "first_cache" };
    if (input.newPostAdded) return { cache: true, heartbeat: false, reason: "new_posts" };
    if (input.imagesDownloaded > 0) return { cache: true, heartbeat: false, reason: "images_saved" };
    if (intervalElapsed) return { cache: true, heartbeat: false, reason: "content_changed" };
    // 変化は次回以降の同期（前回の書き込みから10分後）で保存される
    return { cache: false, heartbeat: false, reason: "throttled" };
  }
  if (!input.previousSync) return { cache: false, heartbeat: true, reason: "first_heartbeat" };
  const statusDiffers = syncStatusChanged(input.previousSync, input.nextSync);
  if (statusDiffers && intervalElapsed) return { cache: false, heartbeat: true, reason: "status_changed" };
  if (sinceLast >= SYNC_STATE_REFRESH_MS) return { cache: false, heartbeat: true, reason: "refresh" };
  return { cache: false, heartbeat: false, reason: statusDiffers ? "throttled" : "unchanged" };
}

/** KVへの書き込みを1回行う。失敗（1日の書き込み上限など）しても例外を外へ出さず、false を返す */
async function tryWrite(what: string, write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({ event: "social-sync-kv-write-failed", what, reason: err instanceof Error ? err.message.slice(0, 200) : "unknown_error" }));
    return false;
  }
}

export interface SocialSyncDeps {
  /** 現在時刻（テスト用） */
  now?: () => number;
}

/**
 * Facebook・Instagram・Threadsの投稿を取得し、画像をKVへ保存したうえでキャッシュを更新する。
 * 定期実行（worker/social-cron → /api/admin/sync-social-posts）と、管理者の手動同期から呼び出される。
 * 閲覧者のアクセスをきっかけに実行されることはない（/api/social-feed は保存済みの結果を読むだけ）。
 *
 * 方針：
 * - 認証情報が未設定のプラットフォームは呼び出さずスキップする（エラーにしない）
 * - SNSごとに取得を分離し、1つが失敗しても他のSNSの結果だけで更新する
 * - 失敗・未設定のSNSは、直前に正常取得できていた投稿をそのまま引き継ぐ（last known good）
 * - KVへの書き込みは planSyncWrites が決めたときだけ（変化が無ければ書き込まない）
 * - KVへの書き込みに失敗しても例外にせず、保存済みの投稿をそのまま表示し続ける（kvWriteFailed）
 */
export async function runSocialSync(env: SocialSyncEnv, deps: SocialSyncDeps = {}): Promise<SocialSyncResult> {
  const limit = parseLimit(env.SOCIAL_POST_LIMIT);
  const apiVersion = env.META_GRAPH_API_VERSION;
  const token = env.META_ACCESS_TOKEN;
  const nowMs = (deps.now ?? Date.now)();
  const checkedAt = new Date(nowMs).toISOString();
  const { cache: previous, sync: previousSync } = await readFeedState(env);

  // 3つのSNSは互いに独立して同時に取得する（1つの失敗・遅延が他へ波及しない）
  const [facebook, instagram, threads] = await Promise.all([
    fetchPlatform(Boolean(env.FACEBOOK_PAGE_ID && token), async () => {
      const raw = await fetchFacebookPosts({ pageId: env.FACEBOOK_PAGE_ID!, accessToken: token!, apiVersion, limit });
      return raw.map(normalizeFacebookPost).filter((p): p is SocialPost => p !== null);
    }),
    fetchPlatform(Boolean(env.INSTAGRAM_USER_ID && token), async () => {
      const raw = await fetchInstagramMedia({ userId: env.INSTAGRAM_USER_ID!, accessToken: token!, apiVersion, limit });
      return raw.map(normalizeInstagramMedia).filter((p): p is SocialPost => p !== null);
    }),
    // Threads APIはgraph.threads.netという別ホスト・別トークン（THREADS_ACCESS_TOKEN）のため、
    // Facebook/Instagram用のMETA_ACCESS_TOKENとは独立して認証情報を確認する。
    fetchPlatform(Boolean(env.THREADS_USER_ID && env.THREADS_ACCESS_TOKEN), async () => {
      const raw = await fetchThreadsPosts({ userId: env.THREADS_USER_ID!, accessToken: env.THREADS_ACCESS_TOKEN!, limit });
      return raw.map(normalizeThreadsPost).filter((p): p is SocialPost => p !== null);
    }),
  ]);

  const succeeded = (o: PlatformOutcome) => o.attempted && o.error === null;
  const status: SocialFeedStatus = {
    facebook: statusFor(facebook.attempted, succeeded(facebook)),
    instagram: statusFor(instagram.attempted, succeeded(instagram)),
    threads: statusFor(threads.attempted, succeeded(threads)),
  };
  const anySucceeded = succeeded(facebook) || succeeded(instagram) || succeeded(threads);
  const lastSuccessAt = anySucceeded ? checkedAt : (previousSync?.lastSuccessAt ?? null);
  const platforms = nextPlatformRecords(previousSync, { facebook, instagram, threads }, checkedAt);
  const nextSync: SocialSyncHeartbeat = { checkedAt, lastSuccessAt, status, platforms };

  const baseResult = {
    checkedAt,
    facebookFetched: facebook.posts.length,
    instagramFetched: instagram.posts.length,
    threadsFetched: threads.posts.length,
    facebookError: facebook.error,
    instagramError: instagram.error,
    threadsError: threads.error,
  };

  const previousPosts = previous?.posts ?? [];

  if (!anySucceeded) {
    // 全SNSが未設定または失敗。保存済みの投稿は一切変更せず、必要なときだけ実行状況を記録する。
    const plan = planSyncWrites({
      nowMs,
      hasPreviousCache: Boolean(previous),
      contentChanged: false,
      newPostAdded: false,
      imagesDownloaded: 0,
      previousSync,
      nextSync,
    });
    const written = plan.heartbeat ? await tryWrite("heartbeat", () => writeHeartbeat(env, nextSync)) : null;
    const noneAttempted = !facebook.attempted && !instagram.attempted && !threads.attempted;
    return {
      ok: false,
      ...baseResult,
      posts: previousPosts,
      status,
      updatedAt: lastSuccessAt,
      changed: false,
      savedCount: 0,
      imagesDownloaded: 0,
      imagesFailed: 0,
      skippedReason: noneAttempted ? "no_credentials_configured" : "all_platforms_failed",
      persisted: written ? "heartbeat" : "none",
      writeReason: plan.reason,
      kvWriteFailed: written === false,
    };
  }

  // 失敗・未設定のSNSは、直前まで表示できていた投稿をキャッシュから引き継ぐ
  // （一時的なAPI障害でも、そのSNSの投稿が突然消えないようにするため）。
  const carried = (platform: SocialPost["platform"], o: PlatformOutcome) =>
    succeeded(o)
      ? []
      : previousPosts
          .filter((p) => p.platform === platform)
          // 引き継いだ投稿の元画像URLは期限切れの可能性が高いため再取得しない（保存済みの画像だけを使う）
          .map((p) => ({ ...p, imageUrl: null, thumbnailUrl: null }));

  const merged = dedupePosts([
    ...facebook.posts,
    ...instagram.posts,
    ...threads.posts,
    ...carried("facebook", facebook),
    ...carried("instagram", instagram),
    ...carried("threads", threads),
  ])
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, limit * 3);

  const mirrored = await mirrorPostImages(env, merged, previousPosts, nowMs);
  const signature = postsSignature(mirrored.posts);
  const changed = signature !== (previous?.signature ?? postsSignature(previousPosts)) || !previous;
  const previousIds = new Set(previousPosts.map((p) => `${p.platform}:${p.id}`));
  const newPostAdded = mirrored.posts.some((p) => !previousIds.has(`${p.platform}:${p.id}`));

  const plan = planSyncWrites({
    nowMs,
    hasPreviousCache: Boolean(previous),
    contentChanged: changed,
    newPostAdded,
    imagesDownloaded: mirrored.downloaded,
    previousSync,
    nextSync,
  });
  let written: boolean | null = null;
  if (plan.cache) {
    written = await tryWrite("cache", () => writeCache(env, mirrored.posts, status, signature, nextSync, checkedAt));
  } else if (plan.heartbeat) {
    written = await tryWrite("heartbeat", () => writeHeartbeat(env, nextSync));
  }

  return {
    ok: true,
    ...baseResult,
    posts: mirrored.posts,
    status,
    updatedAt: lastSuccessAt,
    changed,
    savedCount: mirrored.posts.length,
    imagesDownloaded: mirrored.downloaded,
    imagesFailed: mirrored.failed,
    persisted: written ? (plan.cache ? "cache" : "heartbeat") : "none",
    writeReason: plan.reason,
    kvWriteFailed: written === false || mirrored.writeFailed,
  };
}

function statusChanged(a: SocialFeedStatus | undefined, b: SocialFeedStatus): boolean {
  return !a || a.facebook !== b.facebook || a.instagram !== b.instagram || a.threads !== b.threads;
}

function statusFor(attempted: boolean, succeeded: boolean): PlatformSyncStatus {
  if (!attempted) return "not_configured";
  return succeeded ? "ok" : "error";
}

/** アクセストークン等の秘密情報を含めない、ログ出力用の要約を作る */
export function summarizeForLog(result: SocialSyncResult): Record<string, unknown> {
  return {
    event: "social-sync",
    syncedAt: new Date().toISOString(),
    ok: result.ok,
    facebookFetched: result.facebookFetched,
    instagramFetched: result.instagramFetched,
    threadsFetched: result.threadsFetched,
    savedCount: result.savedCount,
    changed: result.changed,
    imagesDownloaded: result.imagesDownloaded,
    imagesFailed: result.imagesFailed,
    facebookError: result.facebookError,
    instagramError: result.instagramError,
    threadsError: result.threadsError,
    // 失敗の種類（token_expired ならアクセストークンの更新が必要）
    facebookErrorKind: result.facebookError ? classifySyncError(result.facebookError) : null,
    instagramErrorKind: result.instagramError ? classifySyncError(result.instagramError) : null,
    threadsErrorKind: result.threadsError ? classifySyncError(result.threadsError) : null,
    skippedReason: result.skippedReason ?? null,
    persisted: result.persisted,
    writeReason: result.writeReason,
    kvWriteFailed: result.kvWriteFailed,
  };
}
