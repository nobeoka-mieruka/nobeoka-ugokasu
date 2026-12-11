import type { YoutubeVideo } from "../src/types/youtube";
import type { SocialSyncEnv } from "./env";
import { fetchYoutubeUploads, type YoutubePlaylistItemRaw } from "./youtubeClient";
import { readYoutubeCache, writeYoutubeCache } from "./youtubeKv";

const DEFAULT_MAX_RESULTS = 6;

/**
 * 動画一覧が前回と同じとき、KVへ保存し直す間隔。これより新しい保存があれば書き込まない
 *（Cloudflare KV 無料プランの書き込み上限：アカウント全体で1日1,000回）。
 */
export const YOUTUBE_REWRITE_UNCHANGED_MS = 6 * 60 * 60 * 1000;

function normalizeYoutubeVideo(raw: YoutubePlaylistItemRaw): YoutubeVideo {
  return {
    id: raw.videoId,
    title: raw.title || "YouTube動画",
    description: raw.description,
    publishedAt: raw.publishedAt,
    thumbnailUrl: raw.thumbnailUrl,
    videoUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(raw.videoId)}`,
    channelTitle: raw.channelTitle,
  };
}

export interface YoutubeSyncResult {
  ok: boolean;
  /** 表示に使うべき動画一覧。成功時は新規取得分、失敗時は直前のキャッシュのフォールバック */
  videos: YoutubeVideo[];
  /** postsが最後に確定した日時（ISO 8601）。一度もキャッシュが無い場合はnull */
  updatedAt: string | null;
  attempted: boolean;
  fetchedCount: number;
  error: string | null;
  /** 今回KVへ書き込んだか（動画一覧が変わらなければ書き込まない） */
  written: boolean;
  /** KVへの書き込みに失敗したか（取得した動画一覧はそのまま返す） */
  kvWriteFailed: boolean;
}

export interface YoutubeSyncDeps {
  now?: () => number;
}

/**
 * YouTubeチャンネルのアップロード動画を取得し、KVキャッシュを更新する。
 *
 * 方針：
 * - 認証情報（APIキー・プレイリストID）が未設定の場合は呼び出さずスキップする（エラーにしない）
 * - 取得に失敗した場合は、既存のキャッシュを一切変更せず、そのまま返す
 * - 取得した動画一覧が保存済みと同じで、保存から6時間たっていなければKVへ書き込まない
 * - KVへの書き込みに失敗しても、取得できた動画一覧をそのまま返す（取得失敗とは扱わない）
 */
export async function runYoutubeSync(env: SocialSyncEnv, deps: YoutubeSyncDeps = {}): Promise<YoutubeSyncResult> {
  const nowMs = (deps.now ?? Date.now)();
  const previous = await readYoutubeCache(env);
  const apiKey = env.YOUTUBE_API_KEY;
  const playlistId = env.YOUTUBE_UPLOADS_PLAYLIST_ID;

  if (!apiKey || !playlistId) {
    return {
      ok: false,
      videos: previous?.videos ?? [],
      updatedAt: previous?.updatedAt ?? null,
      attempted: false,
      fetchedCount: 0,
      error: null,
      written: false,
      kvWriteFailed: false,
    };
  }

  let videos: YoutubeVideo[];
  try {
    const raw = await fetchYoutubeUploads({ playlistId, apiKey, maxResults: DEFAULT_MAX_RESULTS });
    videos = raw
      .map(normalizeYoutubeVideo)
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  } catch (err) {
    return {
      ok: false,
      videos: previous?.videos ?? [],
      updatedAt: previous?.updatedAt ?? null,
      attempted: true,
      fetchedCount: 0,
      error: err instanceof Error ? err.message : "unknown_error",
      written: false,
      kvWriteFailed: false,
    };
  }

  const base = { ok: true, videos, attempted: true, fetchedCount: videos.length, error: null };
  const previousAt = previous ? Date.parse(previous.updatedAt) : Number.NaN;
  const unchanged = previous !== null && JSON.stringify(previous.videos) === JSON.stringify(videos);
  if (unchanged && Number.isFinite(previousAt) && previousAt <= nowMs && nowMs - previousAt < YOUTUBE_REWRITE_UNCHANGED_MS) {
    // 動画一覧に変化なし：書き込まない（保存済みの日時のまま返す）
    return { ...base, updatedAt: previous.updatedAt, written: false, kvWriteFailed: false };
  }
  const updatedAt = new Date(nowMs).toISOString();
  try {
    await writeYoutubeCache(env, videos, updatedAt);
    return { ...base, updatedAt, written: true, kvWriteFailed: false };
  } catch (err) {
    // 1日の書き込み上限など。取得できた動画一覧はそのまま表示する
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({ event: "youtube-sync-kv-write-failed", reason: err instanceof Error ? err.message.slice(0, 200) : "unknown_error" }));
    return { ...base, updatedAt, written: false, kvWriteFailed: true };
  }
}

/** アクセストークン等の秘密情報を含めない、ログ出力用の要約を作る */
export function summarizeYoutubeSyncForLog(result: YoutubeSyncResult): Record<string, unknown> {
  return {
    event: "youtube-sync",
    syncedAt: new Date().toISOString(),
    ok: result.ok,
    attempted: result.attempted,
    fetchedCount: result.fetchedCount,
    error: result.error,
    written: result.written,
    kvWriteFailed: result.kvWriteFailed,
  };
}
