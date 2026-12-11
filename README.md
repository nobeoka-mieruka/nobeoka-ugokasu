# 福富千恵と延岡を動かす会 公式ホームページ

政治団体「福富千恵と延岡を動かす会」の公式ホームページです。
Astro + TypeScript + Tailwind CSSで構築された静的サイトで、Cloudflare Pagesでの公開を想定しています。

このREADMEは、エンジニアでない方でも更新作業ができるように、できるだけ分かりやすく書いています。

---

## 目次

1. [サイトを起動する方法](#1-サイトを起動する方法)
   - [Windows（Smart App Control 有効）での開発](#windowssmart-app-control-有効での開発)
2. [文章を変更する方法](#2-文章を変更する方法)
3. [プロフィールを変更する方法](#3-プロフィールを変更する方法)
4. [写真を変更する方法](#4-写真を変更する方法)
5. [活動報告を追加する方法](#5-活動報告を追加する方法)
   - [5-2. FacebookやInstagramの投稿を追加する方法](#5-2-facebookやinstagramの投稿を追加する方法)
6. [お知らせを追加する方法](#6-お知らせを追加する方法)
7. [提言を更新する方法](#7-提言を更新する方法)
8. [意見募集テーマを追加する方法](#8-意見募集テーマを追加する方法)
9. [分析結果を公開する方法](#9-分析結果を公開する方法)
10. [GoogleフォームURLを設定する方法](#10-googleフォームurlを設定する方法)
11. [LINEとFacebook・Instagramを設定する方法](#11-lineとfacebookinstagramを設定する方法)
12. [OGP画像を変更する方法](#12-ogp画像を変更する方法)
13. [公開URLを変更する方法](#13-公開urlを変更する方法)
14. [allowIndexingをtrueにする方法](#14-allowindexingをtrueにする方法)
15. [campaignModeの説明](#15-campaignmodeの説明)
16. [Google Search Consoleの設定](#16-google-search-consoleの設定)
17. [サイトマップの送信方法](#17-サイトマップの送信方法)
18. [Google Analyticsの設定](#18-google-analyticsの設定)
19. [Cloudflare Pagesへの公開方法](#19-cloudflare-pagesへの公開方法)
20. [GitHubへ反映する方法](#20-githubへ反映する方法)
21. [独自ドメインへ移行する方法](#21-独自ドメインへ移行する方法)
22. [個人情報を公開しないための確認](#22-個人情報を公開しないための確認)
23. [公職選挙法上の確認が必要な項目](#23-公職選挙法上の確認が必要な項目)
24. [公開前チェックリスト](#24-公開前チェックリスト)
25. [動画（YouTube）を追加する方法](#25-動画youtubeを追加する方法)

---

## 1. サイトを起動する方法

事前に [Node.js](https://nodejs.org/)（18以上推奨）をインストールしてください。

```bash
npm install
npm run dev
```

ブラウザで `http://localhost:4321` を開くとサイトが確認できます。ファイルを保存すると自動で画面が更新されます。

停止するには、ターミナルで `Ctrl + C` を押してください。

### Windows（Smart App Control 有効）での開発

Astro 7 は Rust 製のネイティブモジュール（`.node` ファイル）を使います。Windows 11 の Smart App Control（SAC）が有効だと、署名の無いネイティブモジュールの読み込みが止められ、`npm run dev` / `npm run build` が次のエラーで失敗することがあります。

```text
Error: Cannot find native binding. ... Cannot find module '@astrojs/compiler-binding-wasm32-wasi'
```

2026年12月時点で止められるのは `@astrojs/compiler-binding-win32-x64-msvc`（Astro のコンパイラー）だけです（イベント ビューアー → アプリケーションとサービス ログ → Microsoft → Windows → CodeIntegrity → Operational に記録されます）。rolldown・lightningcss・sharp・satteri・esbuild は読み込めています。

**SAC・Defender などのセキュリティ設定は変更しません。** 代わりに、同じ版の WebAssembly 版コンパイラー（`@astrojs/compiler-binding-wasm32-wasi`）を追加します。Astro はネイティブ版を読み込めないと WebAssembly 版へ自動で切り替えます。

```powershell
npm ci                  # 直後に setup:windows が自動で動く（postinstall）
npm run dev             # http://localhost:4321
npm run build
npm test
```

- `npm ci` / `npm install` を実行すると追加した WebAssembly 版は消えますが、実行し忘れが起きないよう次の3か所で自動的に入れ直します（何度実行しても問題ありません）。
  - `postinstall`：`npm ci` / `npm install` の直後。失敗しても install 自体は止めません。
  - `predev` / `prebuild`：`npm run dev` / `npm run build`（`npm test` を含む）の直前。それでも読み込めないときは理由を表示して止まります。
  - 手動で直すときは `npm run setup:windows`。`npm ci --ignore-scripts` のときは postinstall が動かないため、dev・build の直前に入れ直されます。
- 実行中に `ExperimentalWarning: WASI is an experimental feature` と表示されることがありますが、問題ありません。
- `npm run setup:windows` は Windows 以外（CI・Cloudflare Pages）では何もしません。本番のビルドは従来どおりネイティブ版で行われます。
- 出力は同じです：WebAssembly 版でビルドした `dist` を Cloudflare Pages のプレビュー（Linux・ネイティブ版）と比べ、CSS・JavaScript は全ファイル一致、HTML も SNS 投稿の取得時刻・日付・Cloudflare が後から挿入する解析タグ以外は一致することを確認しました（2026-12-11）。
- 今後の更新で lightningcss や sharp まで止められた場合、これらには WebAssembly 版への自動切り替えがありません。そのときは WSL2（Ubuntu）や GitHub Codespaces など Linux 環境で `npm ci && npm run dev` を実行してください（WSL2 にはディストリビューションのインストールが必要です）。

---

## 2. 文章を変更する方法

サイト内の主な文章は、以下のファイルにまとまっています。

| 内容 | ファイル |
|---|---|
| トップページ | `src/pages/index.astro` |
| プロフィール本文 | `src/data/profile.ts` |
| 提言の内容 | `src/data/vision.ts` |
| ナビゲーションメニュー | `src/data/navigation.ts` |
| 団体名・住所・メール等 | `src/config/siteConfig.ts` |

`.astro` ファイルはHTMLに似た形式です。日本語の文章部分だけを書き換えれば、レイアウトを壊さずに更新できます。

---

## 3. プロフィールを変更する方法

`src/data/profile.ts` を開いてください。

- `profileBasics`：氏名・生年月日・学歴・経歴などの基本情報
- `profileChapters`：プロフィールページの各章（見出しと本文）
- `profileClosingMessage`：プロフィールページ末尾のメッセージ

**注意**：確認できていない経歴・資格・実績・受賞歴は追加しないでください。事実確認ができた内容のみ追記してください。

---

## 4. 写真を変更する方法

### トップページ・プロフィールページの人物写真（自動でWebP/AVIF最適化される場合）

トップページとプロフィールページの福富千恵さんの写真は、`src/assets/images/profile/fukutomi-chie.jpg` を使っています。
このフォルダの画像は、ビルド時に自動でAVIF/WebPへの変換・複数サイズへのリサイズ・`srcset`生成が行われます（`astro:assets`の`<Picture>`コンポーネントを使用）。

写真を差し替える手順：

1. 高解像度の正方形に近い写真（顔が写真の中心付近にあるもの）を用意します。
2. `src/assets/images/profile/fukutomi-chie.jpg` を新しい写真で上書きします（同じファイル名でOKです。別名にする場合は、後述のimport文も変更してください）。
3. `npm run dev` または `npm run build` を実行すると、自動的に新しい写真から最適化画像が生成されます。
4. 顔が見切れる場合は、`src/pages/index.astro` と `src/pages/profile.astro` 内の
   `style="object-position: center 30%;"`（または`center 25%;`）の数値（0%が上、100%が下）を調整してください。
5. `alt="..."` の説明文も、実際の写真内容に合わせて書き換えてください。

### その他の写真（活動報告・お知らせなど）

活動報告やお知らせの写真は、最適化パイプラインを通さず`public/images/`配下のフォルダにそのまま保存する簡易な方式です。

1. 高解像度の写真ファイル（JPEG/PNG推奨、可能であればWebP/AVIFに変換したものを用意）を用意します。
2. 該当するフォルダ（例：`public/images/activities/`）に保存します。
3. Markdownファイルのfrontmatter（`mainImage.src`など）に画像パスを記入します。
4. `alt` の説明文も、実際の写真内容に合わせて記入してください。

画像フォルダの用途は以下の通りです。

| フォルダ | 用途 |
|---|---|
| `public/images/profile/` | 福富千恵の人物写真 |
| `public/images/activities/` | 活動報告の写真 |
| `public/images/news/` | お知らせ関連の画像 |
| `public/images/voices/` | みんなの声関連の画像 |
| `public/images/flyers/` | ビラのスキャン画像（参考資料用） |
| `public/images/signs/` | 看板のスキャン画像（参考資料用） |
| `public/images/common/` | 共通で使う装飾画像等 |
| `public/images/logo/` | ロゴ画像（正式ロゴ設定済み） |
| `public/images/ogp/` | SNS共有用OGP画像 |

---

## 5. 活動報告を追加する方法

活動報告の追加方法は3種類あります。**いちばん簡単なのは 5-1 の方法です。**

| 方法 | ファイル | こんなときに |
|---|---|---|
| **5-1（推奨）** | `src/data/activityEntries.ts` | SNSに投稿した活動を、サイトにも短くまとめて載せたいとき |
| 5-A | `src/content/activities/*.md` | 目的・実施内容・課題まで含む、長い記事として書きたいとき |
| 5-3 | （設定のみ） | Facebook・Threadsの投稿を自動で反映させたいとき |

いずれの方法で追加しても、**トップページの「最新の活動報告」（最新3件）と活動報告ページ（`/activities/`）の両方へ自動的に反映されます**（`src/data/activities.ts` が共通の取得口になっています）。

**5-1・5-A で登録した活動は、SNSのAPIに一切依存しません。** SNS側が一時的に取得できない状態でも必ず表示されるため、「活動していないサイト」に見えてしまうことを防げます。

---

### 5-1. 活動報告を1件追加する（もっとも簡単な方法／推奨）

**設定ファイル**：`src/data/activityEntries.ts`

`activityEntries` 配列に、次の形でオブジェクトを1件追加するだけです。

```ts
{
  id: "2026-08-25-signboard",                  // 他と重複しない半角英数字
  date: "2026-08-25",                          // 活動日・投稿日（"YYYY-MM-DD"）
  title: "新たに看板を設置しました",              // 見出し
  summary: "延岡市内に活動をお知らせする看板を新しく設置しました。", // 本文概要
  category: "地域活動",                          // カテゴリ
  platform: "facebook",                        // facebook / instagram / threads / website
  url: "https://www.facebook.com/xxxxx/posts/xxxxx", // 投稿URL（省略可）
  image: {                                     // サムネイル（省略可）
    src: "/images/activities/2026-08-25-signboard.jpg",
    alt: "新しく設置した看板",
  },
},
```

| 項目 | 内容 |
|---|---|
| `id` | 他と重複しない半角英数字 |
| `date` | 活動日・投稿日（`"YYYY-MM-DD"`形式）。未来の日付にすると、その日まで自動的に非表示になります |
| `title` | 見出し |
| `summary` | カードに表示する本文概要（2〜3行程度） |
| `category` | カテゴリ（例：`"地域活動"` `"意見交換会"` `"福祉"` `"子育て"` `"防災"`） |
| `platform` | 掲載元。`"facebook"` / `"instagram"` / `"threads"`、SNS投稿がない場合は `"website"` |
| `url` | 投稿の公開URL（省略可。省略するとリンクなしの情報カードになります） |
| `image` | サムネイル画像（省略可）。画像は `public/images/activities/` に置き、`"/images/activities/ファイル名.jpg"` の形で指定します |
| `updatedAt` | 後から内容を更新した場合の更新日（省略可） |

保存して `npm run build` が通れば完了です。並び順は日付の新しい順に自動で並び替えられます。

**注意：実際に行っていない活動は登録しないでください。日付・場所・内容を推測で埋めないでください。**

---

### 5-A. 長い記事として活動報告を書く方法

`src/content/activities/_TEMPLATE.md.example` をコピーして、同じフォルダに新しいファイル名（例：`2026-02-shien-koryukai.md`）で保存してください。

frontmatter（ファイル先頭の`---`で囲まれた部分）に必要事項を入力し、本文に「活動の目的」「実施内容」「参加者から寄せられた声」「分かった課題」「今後の対応」を記入します。

公開する準備ができたら、frontmatterの `published: false` を `published: true` に変更してください（`false`のままだとサイトに表示されません）。

**実際に行っていない活動は作成しないでください。日付や場所を推測で埋めないでください。**

---

### 5-2. FacebookやInstagramの投稿を追加する方法（従来からの登録方式）

> **新しく追加する場合は 5-1（`src/data/activityEntries.ts`）をおすすめします。** この 5-2 は、投稿の埋め込み表示や、同じ内容をFacebookとInstagramの両方へ投稿した場合の1枚化など、追加の機能が必要なときに使ってください。すでにこの方式で登録済みの投稿はそのまま動作します。

活動報告ページ（`/activities`）では、公式サイトの活動報告に加えて、Facebook・Instagramで公開した投稿も一覧に表示できます。Meta APIやアクセストークンは不要で、投稿URLを手動で登録するだけの方式です。

**設定ファイル**：`src/data/snsActivities.ts`

1. Facebook／Instagramで対象の投稿を「公開」設定で開き、投稿のURLをコピーする
2. `src/data/snsActivities.ts` の `snsActivities` 配列に、次の項目を入力した1件を追加する

   | 項目 | 内容 |
   |---|---|
   | `id` | 他と重複しない半角英数字（例：`"2026-08-01-summer-festival"`） |
   | `date` | 投稿日（`"YYYY-MM-DD"`形式） |
   | `title` | 活動報告の見出し |
   | `description` | 短い説明文（長い場合はカード上で自動的に省略されます） |
   | `platform` | `"facebook"` または `"instagram"` |
   | `postUrl` | 投稿の公開URL |
   | `image` | サムネイル画像（省略可。省略時はアイコンのプレースホルダーを表示） |
   | `embedEnabled` | 投稿の埋め込み表示ボタンを出す場合は `true` |

3. 保存すると、`npm run build`（または開発サーバー）で自動的に活動報告ページへ反映されます。並び順は投稿日の新しい順に自動で並び替えられます。

**Facebookに投稿した例：**
```ts
{
  id: "2026-08-01-summer-festival",
  date: "2026-08-01",
  title: "夏祭りに参加しました",
  description: "地域の夏祭りで啓発活動を行いました。",
  platform: "facebook",
  postUrl: "https://www.facebook.com/xxxxx/posts/xxxxx",
  image: { src: "/images/activities/sns/2026-08-01.jpg", alt: "夏祭りで啓発活動を行う様子" },
  embedEnabled: true,
},
```

**Instagramに投稿した例：**
```ts
{
  id: "2026-08-01-summer-festival-ig",
  date: "2026-08-01",
  title: "夏祭りに参加しました",
  description: "地域の夏祭りで啓発活動を行いました。",
  platform: "instagram",
  postUrl: "https://www.instagram.com/p/xxxxxxxxxxx/",
  embedEnabled: true,
},
```

**同じ内容をFacebookとInstagramの両方に投稿した場合**：カードを2枚に分けず1枚にまとめられます。上記のいずれかのエントリーに `crossPostPlatform` と `crossPostUrl` を追加してください。

```ts
{
  // ...上記のFacebook投稿の例に加えて
  crossPostPlatform: "instagram",
  crossPostUrl: "https://www.instagram.com/p/xxxxxxxxxxx/",
},
```

**公式アカウントのURL設定場所**：`src/config/socialConfig.ts` で一元管理しています（正式URLが既定値として設定済みのため、通常は変更不要です）。`src/data/socialLinks.ts` の `facebook` / `instagram` / `threads` はここから値を読み込むだけで、直接書き換えないでください。活動報告が1件も表示できない場合は、「最新情報はSNSでも発信しています」という案内と、公式URLへのリンクボタンが自動的に表示されます（詳しくは下の「活動報告が表示されないときの動き」を参照）。

**投稿が表示されない・埋め込みが読み込まれない場合の確認方法**：
- `postUrl` が実際に「公開」設定の投稿を指しているか確認してください（非公開・友達限定の投稿は埋め込めません）
- Facebookの埋め込みは `https://www.facebook.com/plugins/post.php?href=...`、Instagramの埋め込みは投稿URLの末尾に`/embed`を付けた公式エンドポイントを利用しています。ブラウザの広告ブロッカーやトラッキング防止設定によって読み込みがブロックされる場合がありますが、その場合もタイトル・日付・説明文・画像・投稿リンクは表示され続けます
- 埋め込みが崩れる場合でも、「Facebookで見る」「Instagramで見る」ボタンから投稿を直接確認できます

---

### 5-3. FacebookページとInstagramの投稿を自動反映する仕組み（上級者向け）

5-2の手動登録とは別に、Facebookページ・Instagramプロアカウント・Threadsへ新しく投稿すると、バックグラウンドの定期同期（3分ごと）で取得され、原則として投稿から5分以内にトップページと活動報告ページへ反映されます（閲覧者がページを開いたときにSNSへ問い合わせる仕組みではありません）。アクセストークン等の秘密情報はCloudflare Pagesの暗号化されたSecretsにのみ保存し、GitHubやフロントエンドのコードには一切含まれません。

- 設定手順は [META_SOCIAL_SETUP.md](./META_SOCIAL_SETUP.md)（詳しいMeta側の操作は [docs/social-sync-setup.md](./docs/social-sync-setup.md)）にまとめています
- 設定が完了するまでは、この機能は自動的に「投稿0件」として扱われます。5-1・5-2の手動登録やサイトのデザインには一切影響しません
- 手動登録した投稿と、自動取得された投稿で同じURLのものがある場合は、重複せず1件だけ表示されます
- 片方のSNS（例：Instagram）だけ取得に失敗しても、もう片方（Facebook）の投稿は通常どおり表示されます

---

### 5-3b. SNS投稿がサイトへ反映されるまで（自動更新の仕組み）

SNSへ投稿してから、写真付きカードとしてサイトへ載るまでの流れです。

```
Facebook / Instagram / Threads へ投稿
        ↓ 3分ごと（Cloudflare Cron Triggers：worker/social-cron）
/api/admin/sync-social-posts（Cloudflare Pages Functions）
  ├ SNSごとに独立して公式APIから取得（1つが失敗しても他は更新。失敗したSNSは直前の投稿を保持）
  ├ 投稿画像を取得してCloudflare KVへ保存（期限付きのSNS画像URLは保存・表示しない）
  └ 内容が変わったときだけ投稿一覧を保存
        ↓ 30秒キャッシュ
/api/social-feed → トップページ・/activities/ がページ表示後に最新の投稿を反映
  （画像は自社ドメインの /api/social-image?k=... から配信）
        ↓ 15分ごとに内容を比較（GitHub Actions：.github/workflows/refresh-social-posts.yml）
内容が変わったときだけ Cloudflare Pages を再ビルドし、HTMLにも最新の投稿を書き出す
```

- 実際の反映間隔：定期同期が3分ごと、公開APIのキャッシュが30秒のため、投稿から最大でも4〜5分程度です
  （Meta側のAPIの反映遅延がある場合を除く）
- 写真が取得できなかった投稿は、壊れた画像ではなく「画像なし」のカードとして表示します
- SNS欄には「SNS最終更新：○月○日 ○:○○」として、最後に取得できた時刻を小さく表示します

**定期同期Worker（worker/social-cron）とデプロイフックは設定済みです。**
アクセストークンの期限が切れると取得が止まるため（直前の投稿は表示され続けます）、
[META_SOCIAL_SETUP.md](./META_SOCIAL_SETUP.md) の「トークン期限切れ時の更新方法」に沿って更新してください。

（参考：この仕組みを別環境で新たに構築し直す場合の手順は、
`.github/workflows/refresh-social-posts.yml` の冒頭コメントに残しています。）

**必要な環境変数（Cloudflare Pagesの「Variables and Secrets」へ設定）**

| 変数名 | 用途 | 秘密情報 |
|---|---|---|
| `FACEBOOK_PAGE_ID` | FacebookページのID | — |
| `META_ACCESS_TOKEN` | Meta Graph APIのアクセストークン | ✅ Secret |
| `INSTAGRAM_USER_ID` | InstagramプロアカウントのID | — |
| `THREADS_USER_ID` | ThreadsのユーザーID | — |
| `THREADS_ACCESS_TOKEN` | Threads APIのアクセストークン | ✅ Secret |
| `SOCIAL_POST_LIMIT` | 取得件数（既定6） | — |

トークン類は必ずCloudflareのSecretsへ保存し、ソースコード・`public/`・
HTML・JavaScriptへ書き込まないでください。

---

### 5-4. 活動報告が表示されないときの動き（段階的フォールバック）

SNSが一時的に取得できない状態でも、サイトが「活動していないサイト」に見えないよう、次の順に自動的に切り替わります。

| 状況 | 表示される内容 |
|---|---|
| ① SNSの取得に成功 | 最新の投稿を表示 |
| ② SNSの取得に失敗 | サイト側に保存された活動データ（5-1・5-A・前回のスナップショット）を表示 |
| ③ 保存データも0件 | 「最新情報はSNSでも発信しています」という案内と、Facebook・Instagram・Threadsへのリンクを表示 |

- **「SNSの最新投稿を読み込めません」「準備中です」といった技術的・後ろ向きな文言は、閲覧者には表示しません。** 取得エラーはブラウザのコンソール（`[home]` / `[activities]` の警告）にだけ記録されます。原因を調べる際はブラウザの開発者ツールを開いてください。
- ビルド時の同期（`scripts/sync-social-posts.mjs`）も、認証情報が未設定・取得に失敗したプラットフォームについては、**前回のスナップショット（`src/data/socialPostsSnapshot.json`）の投稿をそのまま引き継ぎます。** トークンの期限切れや環境変数の設定漏れだけで、これまで表示できていた活動報告が消えることはありません。
- ③の案内文は `src/components/ActivityFallbackNotice.astro` にまとまっています。文言を変えたい場合はこのファイルを編集してください（同じ案内が画面内に何枚も重複表示されないよう、1箇所に集約しています）。

---

## 6. お知らせを追加する方法

`src/content/news/_TEMPLATE.md.example` をコピーして、同じフォルダに新しいファイルとして保存してください。`category`は次のいずれかを指定します。

`お知らせ` / `活動予定` / `意見交換会` / `活動報告` / `後援会` / `サイト更新`

活動報告と同様、公開時は `published: true` に変更してください。

---

## 7. 提言を更新する方法

提言の骨子は `src/data/vision.ts` にあります。背景・現在感じている課題・提言の内容・目指す変化・市民の声・現在の検討状況を、確認できた内容に沿って更新してください。

各課題別ページ（福祉・子育て・防災）の本文は `src/content/issues/` フォルダのMarkdownファイルで管理しています。内容が十分に充実したら、frontmatterの `draft: true` を `draft: false` に変更すると検索エンジンに表示されるようになります。

**予算額・開始時期・財源・達成率など、確認できていない情報は追加しないでください。**

---

## 8. 意見募集テーマを追加する方法

`src/data/voiceThemes.ts` を編集します。新しいテーマを配列に追加するか、既存テーマの `status`（準備中／受付中／集計中／結果公開中／受付終了）や `period`（募集期間）を更新してください。

**実際に決まっていない募集期間を設定しないでください。**

---

## 9. 分析結果を公開する方法

`src/content/voice-reports/_TEMPLATE.md.example` をコピーして新しいファイルを作成し、12-6章の運用手順（下記）に沿って確認済みの内容のみを記入してください。

1. 回答を収集する
2. 個人情報を削除する
3. 事務局が内容を確認する
4. 必要に応じてAIで分類・要約する
5. 事務局が元の文章と照合する
6. 確認後の内容だけを公開する

記入後、`published: true` に変更すると公開されます。**意見の原文や個人情報は、このリポジトリに保存しないでください。**

---

## 10. GoogleフォームURLを設定する方法

`src/config/voicesConfig.ts` を開き、`googleFormUrl` に発行したGoogleフォームのURLを入力してください。

```ts
googleFormUrl: "https://forms.gle/xxxxxxxxxxxx",
```

空欄のままだと、サイト上には「現在、意見受付フォームを準備しています。」と表示されます。

---

## 11. LINEとFacebook・Instagramを設定する方法

**Facebook・Instagram**：公式アカウントのURLは `src/config/socialConfig.ts` に既定値として設定済みです。ヘッダー・フッター・スマートフォンメニュー・活動報告ページなど、サイト内のすべてのFacebook/Instagramリンクはこの1箇所から自動的に反映されます。URLを変更する必要がある場合のみ、このファイルの`DEFAULT_FACEBOOK_PAGE_URL` / `DEFAULT_INSTAGRAM_PROFILE_URL`を書き換えるか、環境変数 `FACEBOOK_PAGE_URL` / `INSTAGRAM_PROFILE_URL` で上書きしてください（`.env.example` 参照）。`src/data/socialLinks.ts` を直接書き換える必要はありません。

**LINE**：`src/data/socialLinks.ts` を開き、該当するURLを入力してください。

```ts
line: "https://line.me/xxxxx",
```

空欄の項目はボタンが自動的に非表示になります。**確認できていないアカウントのURLは入力しないでください。**

---

## 12. OGP画像を変更する方法

**保存場所**：`public/images/ogp/ogp-fukutomi-20260717.png`（1200×630px）

トップページを含め、個別のOGP画像を持たない全ページで共通のOGP画像として使用されています（`src/config/siteConfig.ts` の `defaultOgpImage` で指定）。

「あなたと、延岡を動かす！」「福富千恵と延岡を動かす会」の文言と福富千恵の写真を含んだデザインで、Facebook・X（旧Twitter）・LINE・Discordなどで共有した際に正しく表示されることを確認済みです（`twitter:card` は `summary_large_image` を使用）。

差し替える手順：

1. 1200px × 630pxの画像（PNG推奨）を用意します。スマートフォンでも文字が読める大きさにしてください。
2. `public/images/ogp/` に新しいファイルを追加します。**ファイル名は毎回変更してください**（例：`ogp-fukutomi-20260901.png` のように日付を含める）。FacebookやLINEなどSNS側は画像を「URL単位」でキャッシュするため、同じファイル名のまま中身だけ差し替えると、SNS側に古い画像が表示され続けることがあります。
3. `src/config/siteConfig.ts` の `defaultOgpImage` のパスを新しいファイル名に変更します。
4. 古くなった画像ファイルは `public/images/ogp/` から削除してください。
5. `npm run build` を実行し、`dist/index.html` の `og:image` タグが新しい画像を指しているか確認してください。

活動記事など個別ページ独自のOGP画像を使いたい場合は、Content Collectionsの `mainImage` を設定すると自動的に反映されます。

**関連ファイル**（OGP設定を一元管理）：

- `src/config/siteConfig.ts` — OGP画像パス（`defaultOgpImage`）
- `src/config/seoConfig.ts` — Twitterカード種別、OGP画像の幅・高さ
- `src/components/SeoHead.astro` — `og:image` `og:title` `og:description` 等のmetaタグ出力
- `src/utils/structuredData.ts` — WebPage構造化データの `primaryImageOfPage`

---

## 13. 公開URLを変更する方法

`src/config/siteConfig.ts` の `siteUrl` を変更するだけで、canonical・OGP・サイトマップ・構造化データなどサイト全体へ自動的に反映されます。他のファイルを変更する必要はありません。

---

## 14. allowIndexingをtrueにする方法

`src/config/siteConfig.ts` の `allowIndexing` を `false` から `true` に変更すると、検索エンジンへの表示（インデックス）が許可されます。

**正式公開に伴い、`allowIndexing` は `true` に変更済みです。** 内容を再確認したい場合など、再びクロールを止めたいときは `false` に戻してください。

---

## 15. campaignModeの説明

`src/config/siteConfig.ts` の `campaignMode` は、選挙運動向け表示の切り替えフラグとして用意しています。初期値は `false` です。

**`true` にしただけでは、投票依頼文などは自動的に表示されません。** 選挙関連の文言を追加する場合は、必ず内容を個別に確認し、実装してください（[23. 公職選挙法上の確認が必要な項目](#23-公職選挙法上の確認が必要な項目)を参照）。

---

## 16. Google Search Consoleの設定

1. [Google Search Console](https://search.google.com/search-console) にアクセスし、サイトを登録します。
2. 所有権確認方法として「HTMLタグ」を選び、`content="..."` の値をコピーします。
3. プロジェクト直下に `.env` ファイルを作成し（`.env.example` をコピー）、以下を設定します。

```
PUBLIC_GSC_VERIFICATION=コピーした値
```

4. サイトを再ビルド・再公開すると、`<meta name="google-site-verification">` タグが出力され、所有権が確認できます。

---

## 17. サイトマップの送信方法

サイトは `npm run build` 時に自動で `sitemap-index.xml` を生成します（`@astrojs/sitemap`）。

1. Search Consoleの「サイトマップ」メニューを開きます。
2. `sitemap-index.xml` と入力して送信します。

下書き状態（noindex）のページはサイトマップに含まれません。

---

## 18. Google Analyticsの設定

GA4の測定ID（`G-`から始まる文字列）は秘密情報ではないため、`src/config/seoConfig.ts` に既定値（`G-GYSZ7DQ1D1`）を直接設定済みです。別の測定IDを使いたい場合のみ、`.env` に以下を設定してください（未設定なら既定値が使われます）。

```
PUBLIC_GA_MEASUREMENT_ID=G-XXXXXXXXXX
```

計測タグ（gtag.js）は `src/scripts/analyticsBootstrap.ts` が読み込みます。次の場合はタグ自体を読み込みません。

- 測定IDが空欄の場合
- 本番ホスト（`siteConfig.siteUrl` のホスト名）以外でアクセスした場合（`localhost`・Cloudflare Pagesのプレビューデプロイなど）
- 訪問者が[プライバシーポリシー](/privacy/)ページで「アクセス解析を無効にする」を選択している場合（`localStorage` に保存され、次回以降の訪問にも適用されます）

主要なリンク（Facebook・Instagram・みんなの声フォーム・後援会入会フォーム・後援会規約PDF・お問い合わせ用メールリンク・活動報告の続きを読む）のクリックは、`src/scripts/analyticsBootstrap.ts` が自動的にGA4イベントとして計測します。氏名・メールアドレス・フォーム回答内容・診断結果などの個人情報はイベントへ一切含めません。

---

## 19. Cloudflare Pagesへの公開方法

1. [Cloudflare Pages](https://pages.cloudflare.com/) にログインし、「Create a project」からGitHubリポジトリ（`nobeoka-ugokasu`）を連携します。
2. ビルド設定は以下の通りです。

   - フレームワークプリセット：Astro
   - ビルドコマンド：`npm run build`
   - ビルド出力ディレクトリ：`dist`

3. 環境変数（`.env`の内容）をCloudflare Pagesの「Environment variables」にも設定してください。
4. デプロイが完了すると `https://<プロジェクト名>.pages.dev` で公開されます。

---

## 20. GitHubへ反映する方法

```bash
git add .
git commit -m "更新内容の説明"
git push
```

Cloudflare Pagesと連携していれば、pushするだけで自動的に再デプロイされます。

---

## 21. 独自ドメインへ移行する方法

1. Cloudflare Pagesの「Custom domains」から独自ドメインを追加します。
2. `src/config/siteConfig.ts` の `siteUrl` を新しいドメインに変更します。
3. Search Consoleに新しいドメインのプロパティを追加し、所有権確認・サイトマップ送信をやり直します（[16](#16-google-search-consoleの設定)・[17](#17-サイトマップの送信方法)参照）。
4. 旧URLから新URLへのリダイレクトが必要な場合は、Cloudflare Pagesの `_redirects` 設定を検討してください。

---

## 22. 個人情報を公開しないための確認

- `src/content/` フォルダには、匿名化・要約済みの内容のみを保存してください。アンケートの原文や個人が特定できる情報は絶対に保存しないでください。
- `.env` ファイルは `.gitignore` で除外されています。GitHubにコミットしないでください。
- コミット前に `git status` で差分を確認し、個人情報を含むファイルが含まれていないか確認してください。

---

## 23. 公職選挙法上の確認が必要な項目

以下の項目は、公開前に必ず延岡市選挙管理委員会または専門家（弁護士・行政書士等）へ確認してください。このサイトのコードには、これらの機能は実装していません。

- [ ] サイトの公開時期
- [ ] 投票を依頼する文言の追加可否・表現方法
- [ ] 選挙期間中の表示内容・更新可否
- [ ] 有料広告の出稿
- [ ] 寄附・献金のオンライン決済の導入
- [ ] メール配信（選挙運動用電子メール送信の規制）
- [ ] 推薦者一覧・支持者コメントの掲載可否
- [ ] `campaignMode` を `true` にするタイミングと表示内容

---

## 24. 公開前チェックリスト

- [x] `npm install` が正常に完了する
- [x] `npm run dev` が正常に起動する
- [x] `npm run build` が正常に完了する（`astro check` 0エラー、31ページ生成）
- [x] スマートフォンで横スクロールが発生しない
- [x] 人物写真の顔が切れていない（実写真に差し替え済み。デスクトップ・モバイルでスクリーンショット確認済み）
- [x] 正式団体名が「福富千恵と延岡を動かす会」に統一されている
- [x] 架空の経歴・実績・電話番号がない
- [x] リンク切れがない（`npm run preview` で全ページ200応答を確認）
- [x] 404ページが機能する
- [x] title・descriptionがページごとに重複していない
- [x] canonical・OGPが正しく設定されている
- [x] `sitemap-index.xml` が生成される（下書き・準備中ページは除外済み）
- [x] `robots.txt` が生成される
- [x] 下書きページ（`draft: true`、`published: false`）は個別にnoindexのままである（内容充実まで意図的に非公開）
- [x] 正式公開に伴い `allowIndexing: true` に変更済みである
- [x] 未設定のSNSボタンが表示されていない
- [x] 画像にalt属性が設定されている
- [x] 個人情報がGitHubリポジトリに含まれていない（原文アンケートデータ自体を保存しない設計）
- [x] アンケートの原文が公開されていない
- [x] AI分析が初期状態（`aiAnalysisEnabled: false`）である
- [ ] プライバシーポリシー・サイト利用についての制定日が確定している（現在TODO）
- [x] 発信者情報（団体名・連絡先）がフッターとお問い合わせページに明記されている
- [x] 公的機関の公式サイトと誤認されないデザインになっている（フッターに注記あり）
- [x] [Lighthouse](https://developer.chrome.com/docs/lighthouse/overview/)を実行した（結果は下記「Lighthouse実行結果」参照。数値は環境により変動するため保証はしません）
- [x] Cloudflare Pagesへ公開できる状態である（`dist/` 静的出力、`_headers` 設定済み）
- [ ] [23. 公職選挙法上の確認が必要な項目](#23-公職選挙法上の確認が必要な項目)を専門家に確認した

---

## 25. 動画（YouTube）を追加する方法

`src/data/videos.ts` を開き、`videos` 配列にオブジェクトを1件追加してください。

```ts
export const videos: VideoItem[] = [
  {
    id: "video-001",
    youtubeId: "YouTube動画のID（URLの watch?v= の後ろの部分）",
    title: "動画タイトル",
    description: "動画の説明",
    publishedAt: "2026-07-17",
    category: "activity", // "message" | "activity" | "policy" | "shorts" | "other"
    featured: true, // トップページの「注目の動画」に表示する場合はtrue
  },
];
```

- 動画は `/videos` ページに自動的に一覧表示されます。1件も登録されていない間は「動画を準備しています」という案内が表示されます。
- `featured: true` を付けた動画（最大3件）は、トップページ下部の「注目の動画」セクションに自動的に表示されます。動画が0件、またはfeaturedがすべてfalseの間は、このセクション自体が表示されません。
- ヘッダー・フッターの「動画」メニューは、`videos` 配列が1件以上になった時点で自動的に表示されます（`src/data/navigation.ts`）。それまでは既存メニューを圧迫しないよう非表示にしています。
- YouTube動画は `youtube-nocookie.com` のプライバシー強化モードで埋め込まれ、サムネイル＋再生ボタンをクリックするまでiframeを読み込まない軽量な構成です（自動再生はしません）。

**YouTubeチャンネルURLを設定する方法**：`src/data/socialLinks.ts` の `youtube` に入力してください（10・11章のGoogleフォーム・LINE/Instagramと同じ仕組みです）。空欄の間はヘッダー・フッターにYouTubeアイコンは表示されません。

```ts
youtube: "https://www.youtube.com/@xxxxx",
```

### 将来のYouTube Data API連携について（設計メモ）

現時点ではYouTube Data APIは未実装で、動画情報は `src/data/videos.ts` への手動登録のみです。将来、チャンネルの最新動画を自動取得する場合に備えて、動画データの取得（今は手動データを返すだけ）と表示（`VideoCard.astro` / `VideoPlayer.astro` / `/videos` ページ）を分離してあるため、`videos` 配列を返す部分をAPI呼び出しに差し替えるだけで表示側はそのまま使えます。

**重要**：YouTube Data APIキーは、フロントエンドのコードやGitHubリポジトリに直接書き込まないでください。実装する際は、Cloudflare Pages Functions（`functions/` ディレクトリ）にサーバー側の取得処理を置き、APIキーはCloudflare Pagesの環境変数（シークレット）として設定する構成を想定しています。

---

## Lighthouse実行結果（開発環境での参考値）

Microsoft Edge（headless）を使用し、`npm run preview` で起動したビルド済みサイトに対してデスクトッププリセットで計測しました。実際の数値は実行環境・ネットワーク状況により変動するため、目安としてご利用ください。

| ページ | Performance | Accessibility | Best Practices | SEO |
|---|---|---|---|---|
| ホーム（`/`） | 100 | 100 | 100 | 69 |
| 私たちの提言（`/vision`） | 100 | 100 | 100 | 66 |

**SEOスコアについて**：計測時点では `allowIndexing: false` により全ページを意図的にnoindexにしていたため「Page is blocked from indexing」の指摘で69/66点でした（不具合ではありません）。正式公開に伴い `allowIndexing` は `true` に変更済みのため、次回計測時にはこの減点は解消される見込みです（下書き中の`/issues/*`ページ、`/voices/submit`、`/404`は内容確定まで引き続き個別にnoindexです）。

**Accessibilityスコアについて**：初回計測時にボタン・リンク・バッジ等の文字色コントラスト不足（WCAG AA基準未達）が10箇所以上検出されたため、配色を調整し100/100まで改善しました。具体的には、小さな文字やバッジには常に読みやすい濃い文字色（`text-ink`）を使用し、オレンジ・緑・ピンクなどのアクセントカラーは背景の帯やアイコンなど「文字以外」の部分で表現する方針に統一しています。

---

## 既知の脆弱性について（npm audit）

2026年12月に Astro 7.5.0・sharp 0.35.6 へ更新し、`npm audit` の critical / high はすべて解消しました。

残っているのは moderate 4件（Astro が内部で使う SVG 最適化ライブラリ svgo → css-select → css-what の連鎖）です。上流（Astro・svgo）に修正版がまだ無いため、`npm audit fix --force` は使わず、Astro の更新を待って対応します（`--force` を使うと Astro 5.15.9 への逆戻りが提案されるため、実行しないでください）。

### Astro 7 への更新で変えたこと（2026年12月）

- **Tailwind CSS は v3 のまま**：旧 `@astrojs/tailwind` 統合は Astro 6 以降に非対応（peer dependency が Astro 5 まで）のため削除し、同じ処理（PostCSS の `tailwindcss` → `autoprefixer`）を `astro.config.mjs` の `vite.css.postcss` に直接書いています。Tailwind v4（`@tailwindcss/vite`）へ移行すると既定値の変更で見た目が変わるおそれがあるため、移行する場合は見た目の比較とあわせて別途行ってください。
- **コンテンツコレクション**：設定ファイルは `src/content.config.ts`。各コレクションは `glob()` ローダーで `src/content/<名前>/*.md`（先頭が `_` のテンプレートは除外）を読み込みます。URLに使う値は `entry.slug` ではなく `entry.id`（ファイル名から作られ、従来の slug と同じ値）です。スキーマの `z` は `astro/zod`（Zod 4）から読み込みます。
- **HTMLの空白圧縮**：Astro 7 で `compressHTML` の既定値が `"jsx"` に変わり、要素間の空白が消えて表示が変わるため、`compressHTML: true` を明示しています。
- **Node.js**：Astro 7.5 は Node.js 22.23.4 以上が必要です（CI は Node 24）。
- **テスト用の esbuild**：`test:*` が使う `esbuild` を devDependencies に明示しました（以前は Astro 経由で間接的に入っていたため）。
