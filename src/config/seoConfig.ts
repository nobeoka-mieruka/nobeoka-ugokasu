// =============================================================
// SEO・アクセス解析に関する設定を一元管理するファイルです。
// 値は環境変数（.env）から読み込みます。空欄の場合は該当機能を出力しません。
// .env の作り方は README.md を参照してください。
// =============================================================

export const seoConfig = {
  /** Google Search Console 所有権確認コード（未設定なら出力しない） */
  gscVerification: import.meta.env.PUBLIC_GSC_VERIFICATION ?? "f69UUuOF1LW2fOCniLvDV6wtdDU8gvuPFnNadGXfkZQ",

  /** Bing Webmaster Tools 所有権確認コード（未設定なら出力しない） */
  bingVerification: import.meta.env.PUBLIC_BING_VERIFICATION ?? "",

  /**
   * Google Analytics 4 測定ID（未設定なら計測タグを読み込まない）。
   * 測定IDそのものは秘密情報ではないため、Search Console確認コードと同様に既定値を
   * ここへ直接設定しています。実際に計測が有効になるかは、本番ホストであること・
   * 訪問者がアクセス解析を無効にしていないことも条件になります
   *（src/scripts/analyticsBootstrap.ts参照）。
   */
  ga4Id: import.meta.env.PUBLIC_GA_MEASUREMENT_ID || "G-GYSZ7DQ1D1",

  /** Cloudflare Web Analytics トークン（未設定なら計測タグを読み込まない） */
  cfAnalyticsToken: import.meta.env.PUBLIC_CF_ANALYTICS_TOKEN ?? "",

  /**
   * Cloudflare Pagesの管理画面で「Web Analytics」を有効にしているかどうか。
   * 有効にすると、Cloudflareが配信時に計測タグ（static.cloudflareinsights.com/beacon.min.js）を
   * HTMLへ自動で挿入するため、上の cfAnalyticsToken が空でも計測が行われる。
   * ビルド時には判定できないので、プライバシーポリシーの表示用にここで明示する。
   * 2026-12-02 に本番HTMLへ計測タグが挿入されていることを確認済み。管理画面で無効にしたら false にすること。
   */
  cfPagesWebAnalyticsEnabled: true,

  /** Twitter/X カード種別 */
  twitterCard: "summary_large_image" as const,

  /** 共通OGP画像の幅・高さ（Facebook/LINE等でのプレビュー表示に使用） */
  ogpImageWidth: 1200,
  ogpImageHeight: 630,
} as const;

export type SeoConfig = typeof seoConfig;
