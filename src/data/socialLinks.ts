// 公式SNS・外部連携リンク（未確認のものは空欄のままにしてください）
// 空欄の項目はボタン・アイコンが自動的に非表示になります。
// Facebook・Instagram・ThreadsのURLはここへ直接書き込まず、src/config/socialConfig.ts で
// 一元管理しています（環境変数 FACEBOOK_PAGE_URL / INSTAGRAM_PROFILE_URL / THREADS_PROFILE_URL で上書き可能）。

import { socialConfig } from "../config/socialConfig";

export const socialLinks: Record<"line" | "instagram" | "x" | "facebook" | "threads" | "youtube", string> = {
  /** LINE公式アカウントURL（未設定） */
  line: "",

  /** Instagram URL（src/config/socialConfig.ts で管理） */
  instagram: socialConfig.instagramProfileUrl,

  /** X（Twitter）URL（未設定） */
  x: "",

  /** Facebook URL（src/config/socialConfig.ts で管理） */
  facebook: socialConfig.facebookPageUrl,

  /** Threads URL（src/config/socialConfig.ts で管理） */
  threads: socialConfig.threadsProfileUrl,

  /** YouTube URL（福富千恵のYouTubeチャンネル。詳細は下の youtubeChannel を参照） */
  youtube: "https://www.youtube.com/@fukushinofukutomi",
};

/**
 * 福富千恵のYouTubeチャンネルの表示情報（フッター・トップページのSNS欄・/videos/ で共通利用）。
 *
 * ・後援会の公式チャンネルではなく、福富千恵本人のチャンネルとして表記する。
 * ・name はYouTube上のチャンネル名（2026-12-02 にチャンネルページで確認：「福祉の福富」、
 *   チャンネルID UCNmfAGlmmdDv7mSBRhbg6ZQ）。チャンネル名が変わったらここだけ直す。
 * ・URLは socialLinks.youtube を正とし、ここでは重複して持たない。
 */
export const youtubeChannel = {
  /** YouTube上のチャンネル名 */
  name: "福祉の福富",
  /** サイト上での説明的な呼び方 */
  ownerLabel: "福富千恵のYouTubeチャンネル",
} as const;

export type SocialLinks = typeof socialLinks;

/** 構造化データ Organization/Person の sameAs に含めてよい確認済みリンクのみ抽出 */
export function getConfirmedSocialLinks(): string[] {
  return Object.values(socialLinks).filter((url) => Boolean(url));
}
