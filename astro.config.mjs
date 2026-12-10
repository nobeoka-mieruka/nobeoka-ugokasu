import { defineConfig } from "astro/config";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import sitemap from "@astrojs/sitemap";
import { siteConfig } from "./src/config/siteConfig.ts";
import { videos } from "./src/data/videos.ts";
import { voicePostConfig } from "./src/config/voicePostConfig.ts";

// 掲載できる動画が1本も無い間は /videos/ をサイトマップから外す（ページ・URLは残す）。
// src/data/videos.ts へ動画を追加すれば、自動的にサイトマップへ戻る（7章）。
const hasPublishedVideos = videos.length > 0;

// サイトの公開URLはsrc/config/siteConfig.tsで一元管理しています。
// 独自ドメインへ移行する際はsiteConfig.tsのsiteUrlだけを変更してください。
export default defineConfig({
  site: siteConfig.siteUrl,
  output: "static",
  // 正規URLの方針（末尾スラッシュあり）。Cloudflare Pagesが末尾スラッシュなしのURLを
  // 自動的に308リダイレクトするため、開発サーバーの挙動も本番に合わせて統一する。
  trailingSlash: "always",
  // Astro 7 で既定値が "jsx"（改行を含む要素間の空白をすべて削る）に変わった。
  // "jsx" だと文中のリンク前後などの空白まで消えて表示が変わるため、従来どおりの空白圧縮（true）を明示する。
  compressHTML: true,
  integrations: [
    sitemap({
      // noindexページ（下書き中のissuesページ、フォーム準備中の/voices/submit、404）はサイトマップから除外します。
      // issues/* を本公開する際は、対応するissues/*.mdのdraftをfalseに変更した上でここも見直してください。
      filter: (page) =>
        !page.includes("/voices/submit") &&
        !page.includes("/issues/") &&
        !page.includes("/404") &&
        !page.includes("/staff/") &&
        (hasPublishedVideos || !page.includes("/videos")) &&
        // 専用フォームの準備が整うまで /voice-post/ はnoindexのため、サイトマップからも外す
        (voicePostConfig.formUrl !== null || !page.includes("/voice-post")),
    }),
  ],
  // Tailwind CSS v3 は PostCSS プラグインとして読み込む。
  // 旧 @astrojs/tailwind 統合（Astro 6 以降は非対応）が内部で行っていた設定と同じ内容
  // （tailwindcss → autoprefixer の順。applyBaseStyles: false 相当で、基本スタイルは global.css の @tailwind で読み込む）。
  // Tailwind v4 へ移行すると既定値の変更で見た目が変わるおそれがあるため、現行デザインを保つ v3 を維持している。
  vite: {
    css: {
      postcss: {
        plugins: [tailwindcss(), autoprefixer()],
      },
    },
  },
  image: {
    remotePatterns: [],
  },
});
