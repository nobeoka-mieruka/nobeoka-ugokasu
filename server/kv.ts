import type { SocialFeedStatus, SocialPost } from "../src/types/social";
import type { SocialSyncEnv } from "./env";

/** KVに保存するキャッシュ本体のキー（投稿一覧。内容が変わったときだけ書き込む） */
const CACHE_KEY = "social-posts:cache:v1";
/** 定期同期の実行状況（変化があったとき・一定時間ごとにだけ書き込む小さな値） */
const HEARTBEAT_KEY = "social-posts:heartbeat:v1";

// ---- KVの書き込み回数の上限対策（Cloudflare 無料プラン：アカウント全体で1日1,000回） ----
// 以前は3分ごとの同期が実行状況（heartbeat）を毎回書き込んでいた（1日480回）。他の書き込みと合わせて
// 上限に達すると、UTCの0時（日本時間9時）まで投稿一覧も実行状況も更新できなくなる。
// そこで、同期の記録は次のときだけ書き込む（server/socialSync.ts の planSyncWrites）。
//   ・投稿一覧が変わった（新しい投稿・画像の保存はすぐ。本文の編集などは前回の書き込みから10分以上空けて）
//   ・取得の成否が変わった（前回の書き込みから10分以上空けて）
//   ・何も変わらなくても、前回の書き込みから30分たった（「最終同期」を新しくするため）
// 3分ごとの同期でも、変化が無い日は1日約48回、変化が続く日でも約144回＋新しい投稿の件数に収まる。

/** 何も変わらないときに、実行状況を書き込み直す間隔 */
export const SYNC_STATE_REFRESH_MS = 30 * 60 * 1000;
/** 急ぎでない書き込み（本文の編集・取得の成否の変化）どうしの最短の間隔 */
export const MIN_SYNC_WRITE_INTERVAL_MS = 10 * 60 * 1000;
/**
 * 最後に保存された同期の記録がこれより古ければ「定期同期が止まっている」とみなす。
 * 書き込み直しの間隔（30分）＋同期の間隔（3分）＋KVの反映の遅れ（最大60秒）に余裕を持たせた値。
 */
export const SYNC_STALE_AFTER_MS = 60 * 60 * 1000;

export interface SocialPostsCache {
  posts: SocialPost[];
  /** 投稿一覧の内容を最後に保存した日時（ISO 8601） */
  updatedAt: string;
  /** プラットフォームごとの直近の同期状態 */
  status: SocialFeedStatus;
  /** 投稿一覧の内容から作った署名（変化の検知用） */
  signature?: string;
  /**
   * 投稿一覧を書き込んだ時点の同期の記録（実行状況と同じ形）。投稿一覧を書き込む回は、
   * 実行状況（heartbeat）を別に書き込まず、ここに含めて書き込みを1回にする。
   * 読むときは readSyncState で heartbeat と比べ、新しい方を使う。
   */
  sync?: SocialSyncHeartbeat;
}

/**
 * 取得失敗の種類（画面・ログに出してよい分類だけ。SNS側のエラーメッセージ本文は保存しない）
 * ・token_expired     … アクセストークンの期限切れ・無効（Meta Graph API のエラーコード190）。管理者によるトークン更新が必要
 * ・permission_denied … 権限不足（コード10・200〜299）
 * ・rate_limited      … 呼び出し回数の制限（コード4・17・32・613）。時間をおけば自然に回復する
 * ・api_error         … その他のAPIエラー
 * ・network_error     … 通信できなかった等、APIの応答を得られなかった
 */
export type SyncErrorKind = "token_expired" | "permission_denied" | "rate_limited" | "api_error" | "network_error";

/** SNSごとの取得の記録 */
export interface PlatformSyncRecord {
  /** 最後に取得に成功した日時 */
  lastSuccessAt: string | null;
  /** 最後に取得に失敗した日時 */
  lastFailureAt: string | null;
  /** 現在失敗が続いている場合の種類（成功すると null に戻る） */
  errorKind: SyncErrorKind | null;
  /** 現在の失敗が始まった日時（成功すると null に戻る） */
  failingSince: string | null;
}

export interface SocialSyncHeartbeat {
  /** 最後に同期を実行した日時（成功・失敗を問わない） */
  checkedAt: string;
  /** 最後にいずれかのSNSから取得が成功した日時 */
  lastSuccessAt: string | null;
  status: SocialFeedStatus;
  /** SNSごとの記録（この項目を追加する前に保存された値には無い） */
  platforms?: Partial<Record<keyof SocialFeedStatus, PlatformSyncRecord>>;
}

const DEFAULT_STATUS: SocialFeedStatus = { facebook: "not_configured", instagram: "not_configured", threads: "not_configured" };

/** 保存されているキャッシュを読み込む。存在しない・壊れている場合はnull */
export async function readCache(env: SocialSyncEnv): Promise<SocialPostsCache | null> {
  try {
    const value = await env.SOCIAL_POSTS_KV.get<SocialPostsCache>(CACHE_KEY, "json");
    if (!value || !Array.isArray(value.posts)) return null;
    return { ...value, status: value.status ?? DEFAULT_STATUS };
  } catch {
    return null;
  }
}

/**
 * 投稿一覧に変化があったときだけ呼び出す（KVの書き込み回数を抑えるため）。
 * sync を渡すと同期の記録も同じ値に含める（この回は heartbeat を書き込まなくてよい）。
 * KVへの書き込みに失敗すると例外を投げる（呼び出し側で受け止める）。
 */
export async function writeCache(
  env: SocialSyncEnv,
  posts: SocialPost[],
  status: SocialFeedStatus,
  signature: string,
  sync?: SocialSyncHeartbeat,
  updatedAt: string = new Date().toISOString(),
): Promise<SocialPostsCache> {
  const cache: SocialPostsCache = { posts, updatedAt, status, signature, ...(sync ? { sync } : {}) };
  await env.SOCIAL_POSTS_KV.put(CACHE_KEY, JSON.stringify(cache));
  return cache;
}

export async function readHeartbeat(env: SocialSyncEnv): Promise<SocialSyncHeartbeat | null> {
  try {
    return await env.SOCIAL_POSTS_KV.get<SocialSyncHeartbeat>(HEARTBEAT_KEY, "json");
  } catch {
    return null;
  }
}

export async function writeHeartbeat(env: SocialSyncEnv, heartbeat: SocialSyncHeartbeat): Promise<void> {
  await env.SOCIAL_POSTS_KV.put(HEARTBEAT_KEY, JSON.stringify(heartbeat));
}

function timeOf(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/**
 * 最後に保存された同期の記録。heartbeat と、投稿一覧と一緒に保存した記録（cache.sync）の新しい方。
 * どちらも無ければ null。
 */
export function readSyncState(cache: SocialPostsCache | null, heartbeat: SocialSyncHeartbeat | null): SocialSyncHeartbeat | null {
  const embedded = cache?.sync ?? null;
  if (!embedded) return heartbeat;
  if (!heartbeat) return embedded;
  return timeOf(embedded.checkedAt) > timeOf(heartbeat.checkedAt) ? embedded : heartbeat;
}

/** 投稿一覧（cache）と、最後に保存された同期の記録をまとめて読む */
export async function readFeedState(env: SocialSyncEnv): Promise<{ cache: SocialPostsCache | null; sync: SocialSyncHeartbeat | null }> {
  const [cache, heartbeat] = await Promise.all([readCache(env), readHeartbeat(env)]);
  return { cache, sync: readSyncState(cache, heartbeat) };
}

/**
 * 公開API・ビルド時スナップショット向けに、表示に必要な項目だけへ整える。
 * SNS側の期限付き画像URL（imageUrl/thumbnailUrl）と内部用の imageSource・imageSavedAt は出力しない。
 */
export function toPublicPost(post: SocialPost): SocialPost {
  const { imageSource: _imageSource, imageSavedAt: _imageSavedAt, ...rest } = post;
  return { ...rest, imageUrl: null, thumbnailUrl: null, localImage: post.localImage ?? null };
}

/**
 * 投稿一覧の内容から署名を作る。投稿の追加・削除・本文の編集・画像の差し替えのいずれかで変わる。
 * scripts/social-signature.mjs と同じ計算方法（ビルド済みの内容との差分検知に使う）。
 */
export function postsSignature(posts: SocialPost[]): string {
  // 並び順に左右されないよう、SNS名・投稿IDの順に並べてから計算する
  const material = [...posts]
    .sort((a, b) => `${a.platform}:${a.id}`.localeCompare(`${b.platform}:${b.id}`))
    .map((p) => [p.platform, p.id, p.publishedAt, p.title, p.description, p.permalink, p.localImage?.src ?? "", p.mediaCount ?? 1].join("\u0001"))
    .join("\u0002");
  let hash = 0x811c9dc5;
  for (let i = 0; i < material.length; i++) {
    hash ^= material.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${posts.length}-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
