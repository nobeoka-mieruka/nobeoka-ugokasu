// 公開API（functions/api/youtube-feed.ts）から呼び出される、表示用データの組み立て役です。
// Cloudflare KVに保存済みのキャッシュが新しければそれを返し、古くなっていれば
// その場でYouTube Data APIへ取得しにいきます。取得に失敗した場合は、直前のキャッシュが
// あればそれを返し、無ければ空の結果を返します（/activities・/api/social-feedと同じ設計）。

import type { YoutubeFeedResponse, YoutubeFeedStatus } from "../src/types/youtube";
import type { SocialSyncEnv } from "./env";
import { readYoutubeCache } from "./youtubeKv";
import { runYoutubeSync, summarizeYoutubeSyncForLog } from "./youtubeSync";

/** キャッシュをどれだけの間「新しい」とみなすか。動画は投稿頻度が低いため30分程度で十分 */
export const YOUTUBE_FRESH_TTL_MS = 30 * 60 * 1000;

/**
 * このWorker（同じ実行環境）で最後にYouTubeへ確認した時刻。動画一覧が変わらなければKVへ書き込まない
 *（server/youtubeSync.ts）ため、保存済みの日時だけで判断すると、30分を過ぎた後はアクセスのたびに
 * YouTubeへ問い合わせてしまう。同じ実行環境の中では30分に1回までにする（KVの読み書きは増えない）。
 */
let lastCheckedInIsolateMs = Number.NEGATIVE_INFINITY;

/** テスト用：実行環境の中の確認時刻を消す */
export function resetYoutubeFeedMemory(): void {
  lastCheckedInIsolateMs = Number.NEGATIVE_INFINITY;
}

function channelUrl(env: SocialSyncEnv): string | null {
  return env.YOUTUBE_CHANNEL_ID ? `https://www.youtube.com/channel/${encodeURIComponent(env.YOUTUBE_CHANNEL_ID)}` : null;
}

export async function getYoutubeFeed(env: SocialSyncEnv, deps: { now?: () => number } = {}): Promise<YoutubeFeedResponse> {
  const nowMs = (deps.now ?? Date.now)();
  const cached = await readYoutubeCache(env);
  const cachedAgeMs = cached ? nowMs - Date.parse(cached.updatedAt) : Number.POSITIVE_INFINITY;
  const checkedRecently = nowMs - lastCheckedInIsolateMs < YOUTUBE_FRESH_TTL_MS && nowMs >= lastCheckedInIsolateMs;

  if (cached && (cachedAgeMs < YOUTUBE_FRESH_TTL_MS || checkedRecently)) {
    return { videos: cached.videos, updatedAt: cached.updatedAt, stale: false, status: "ok", fetchFailed: false, channelUrl: channelUrl(env) };
  }

  lastCheckedInIsolateMs = nowMs;
  const result = await runYoutubeSync(env, { now: () => nowMs });

  if (result.ok) {
    return { videos: result.videos, updatedAt: result.updatedAt, stale: false, status: "ok", fetchFailed: false, channelUrl: channelUrl(env) };
  }

  if (result.error) {
    // ページ訪問をきっかけにした自動同期の失敗も、原因調査ができるようログへ残す
    // （APIキー等の秘密情報は含まない。server/youtubeSync.tsのsummarizeYoutubeSyncForLog参照）。
    // eslint-disable-next-line no-console
    console.error(JSON.stringify(summarizeYoutubeSyncForLog(result)));
  }

  const status: YoutubeFeedStatus = !result.attempted ? "not_configured" : result.error ? "error" : "ok";
  return {
    videos: result.videos,
    updatedAt: result.updatedAt,
    stale: result.videos.length > 0,
    status,
    fetchFailed: result.attempted && result.error !== null,
    channelUrl: channelUrl(env),
  };
}
