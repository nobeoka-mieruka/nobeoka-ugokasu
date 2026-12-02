# SNS監視・自動再ビルド 第2段階の設計（未実施・承認待ち）

第1段階（このPR）では、Secret・Cloudflareの設定・D1のスキーマ・本番Workerを変えずにできる範囲だけを実装しました。
この文書は、第2段階で行う次の2つの設計です。**どちらも承認があるまで実行しません。**

- A. Cloudflare Workerによる、GitHub Actionsから独立した異常通知
- B. Cloudflare WorkerによるSNS投稿の変更検出と自動再ビルド

数値は2026年12月2日時点のCloudflare公式ドキュメント（末尾の出典）によります。
当団体のCloudflareの契約プラン（Free／Paid）は**未確認**です。以下はFreeプランを前提にした見積もりです。

---

## 前提：現在の仕組みと課題

| 経路 | 実行間隔 | 実績 |
| --- | --- | --- |
| SNSの定期同期（Worker `nobeoka-ugokasu-social-cron` → `/api/admin/sync-social-posts`） | 3分ごと | 正常（2026-12-02に最終同期が2分前であることを確認） |
| 公開中HTMLの再ビルド（GitHub Actions `refresh-social-posts.yml`） | 15分ごとの予定 | 11/25以降の約7.5日で予定約720回のうち19回（約2.6%）しか動いていない |
| 定期チェック（GitHub Actions `site-monitor.yml`） | 1時間ごとの予定 | 同期間で予定約180回のうち18回（約10%）。10〜20時間空くことがある |

GitHubの定期実行には、次の制約があります。
- 遅延や間引きが起きても、GitHubからは通知されません。
- 公開リポジトリでは、60日間コミットがないと自動で停止します。

そのため、通知と再ビルドの起点は、確実に動いているCloudflareの定期実行に移すのが安全です。

---

## A. 独立した異常通知（Cloudflare Worker）

### 方式

監視専用の小さなWorker（仮称 `nobeoka-ugokasu-watchdog`）を新しく作ります。
- 既存の同期用Workerとは別にします。同期用Workerが止まったことを、その同期用Worker自身では検知できないためです。
- 読むのは公開APIだけで、SNSのトークンやサイトの秘密キーは持ちません。

| 項目 | 内容 |
| --- | --- |
| 実行間隔 | 10分ごと（Cron `*/10 * * * *`） |
| 読み取るもの | `/api/social-feed`（`status`・`checkedAt`・`fetchFailed`）と `/build-version.json`。どちらも公開済みで、認証は不要 |
| 判定 | 第1段階で実装した判定と同じ基準 |
| 重複防止 | KVに「チェックごとの現在の状態」と「最後に通知した日時」を保存する |
| 通知 | 正常から異常になったとき、異常から復旧したときに送る。異常が続く間は24時間ごとに1回だけ再通知する |
| 失敗時 | 通知の送信に失敗したら「通知済み」にせず、次回（10分後）に再送する。送信が3回続けて失敗した場合はログに残す |
| 監視の監視 | Watchdog自身が止まると通知が来なくなる。外部の無料死活監視（例：UptimeRobotなど）でWatchdogの `/health` を見るか、GitHub Actionsの定期チェックがWatchdogの最終実行日時を確認する（どちらも任意） |

判定の基準：
- 取得失敗：`status` に `error` がある場合は「失敗」です。
- 同期停止：最後の同期から15分を超えたら「要確認」、60分を超えたら「失敗」です。

### 通知先の選択肢（どれか1つを選んでください）

| 通知先 | 必要なSecret | 費用 | 注意点 |
| --- | --- | --- | --- |
| 1. GitHubのIssueを作る | 権限を `issues: write` だけにしたGitHubトークン（`GITHUB_ISSUE_TOKEN`） | 無料 | GitHubの通知メールが届く（Actionsが止まっていても届く）。トークンの有効期限管理が必要 |
| 2. Slack／Discord／Google Chat のWebhook | Webhook URL（`ALERT_WEBHOOK_URL`） | 無料 | 普段使っているチャットに届く。URL自体が秘密情報 |
| 3. LINE（Messaging API） | チャネルアクセストークン（`LINE_CHANNEL_TOKEN`）と送信先ID | 無料枠あり | LINE Notifyは2025年3月で終了したため、Messaging APIを使う |
| 4. メール（Cloudflare Email Service） | なし（Workerの `send_email` 設定を使う） | 料金は未確認 | 送信元ドメインをCloudflareへ登録する必要がある。現在は `pages.dev` のみで独自ドメインが無いため、**このままでは使えない** |

通知先のURLやトークンは、Workerの**Secret**（`wrangler secret put`）にだけ保存します。
- ソースコード、`wrangler.toml`、ログには書きません。
- 通知文には、チェックの種類・状態・短い説明・執行部ポータルのURLだけを入れます。SNSのエラー文や個人情報は入れません。

### 費用・負荷（Freeプラン）

- Workerの実行：10分ごとで1日144回。Freeプランの上限は1日10万リクエストです。
- Cron Triggers：既存の同期用と合わせてアカウントで2つ。Freeプランの上限は5つです。
- 定期実行1回あたりのCPU時間の上限は10ミリ秒です。処理の大半は通信待ちで、CPUはほとんど使いません。
- KVの書き込み：状態が変わったときだけです。Freeプランの上限は1日1,000回です。

追加料金は**発生しない見込み**です（契約プランは未確認）。

---

## B. Workerによる変更検出と自動再ビルド

### 方式

既存の同期用Worker（`worker/social-cron`）に、同期の直後に行う「再ビルドの判定」を追加します。
- GitHub Actionsの `refresh-social-posts.yml` と同じ判定（`scripts/social-rebuild.mjs` の `decideSocialRebuild`）を、Workerへ移植します。

```
3分ごと：同期（従来どおり） → 同期の応答を受け取る
  → /api/social-feed の投稿一覧の署名 と /social-build-manifest.json の feedSignature を比べる
  → 不一致 かつ 再ビルドの抑制条件に当たらない → デプロイフックを呼ぶ
```

### 実行間隔と重複防止

| 仕組み | 内容 |
| --- | --- |
| 判定の間隔 | 同期と同じ3分ごと。追加の定期実行（Cron）は不要 |
| 20分間の再ビルド抑制（既存を尊重） | 公開中のビルド（`/social-build-manifest.json` の `generatedAt`）から20分以内は再ビルドしない |
| ビルド中の重複防止（追加） | デプロイフックを呼んだ日時をKVに保存し、そこから20分以内は呼ばない。ビルド中は公開中のビルドの日時がまだ古いままのため、これが無いと3分ごとに呼んでしまう |
| 1日の上限（追加） | 1日最大24回（KVで数える）。上限に達したら、その日は再ビルドせず通知だけする |
| GitHub Actionsとの二重起動 | Workerへの移行後は、`refresh-social-posts.yml` の定期実行を止める（手動実行だけ残す）。移行期間中に両方が動いても、どちらも20分間の抑制で判定するため、重複は最大でも1回程度 |
| 削除・修正の反映 | SNSで投稿を削除・修正すると投稿一覧の署名が変わるため、同じ流れで再ビルドされる。閲覧者の画面では、第1段階の変更により、再ビルドを待たず表示時に削除が反映される |

### 費用（Freeプラン）

- Cloudflare Pagesのビルド：Freeプランは月500回、同時に1件まで、1回の上限20分です。
  - デプロイフックによるビルドも、この回数に数えられると考えるべきです（公式には明記がなく、推定です）。
  - 見積もり：投稿は1日1〜3件で、修正・削除を含めて1日最大5回程度と想定すると、月150回前後です。
  - mainへのマージによるビルドと合わせても500回の範囲内です。1日24回の上限は、万一の暴走時でも月の上限に届きにくくするためのものです。
- Workerの追加処理：既存の3分ごとの実行の中で、公開ファイルを2つ読むだけです。リクエスト数は1日約960回増え、上限1日10万に対して十分に余裕があります。
- KVの書き込み：再ビルドしたときだけ（1日数回）です。現在、同期の記録で1日約480回書き込んでいるため、合わせても上限1日1,000回の範囲内です。
- 定期実行1回あたりのCPU時間の上限（10ミリ秒）：署名の計算は投稿18件までなので小さく済みます。ただし、Freeプランでの実測が必要です（未確認）。

### 失敗時の復旧

| 失敗 | 動き |
| --- | --- |
| デプロイフックの応答がエラー（2xx以外）・通信エラー | 呼んだ日時を記録しない（次回の3分後に再試行する）。3回続けて失敗したら、Aの通知で知らせる |
| ビルド自体の失敗（デプロイフックは成功） | 公開中のビルドが古いままになるため、20分後に再び判定され、1回だけ再試行される。1日の上限で無限に繰り返すことはない。本番デプロイの状態は定期チェックで「失敗」になる |
| 公開APIや公開中のビルドの記録を読めない | 判断できないため再ビルドしない（現在のGitHub Actionsと同じ） |
| Worker自体の停止 | 同期が止まり、Aの監視が「同期停止」として通知する。手動ではGitHub Actionsの「Run workflow」（force）で再ビルドできる |

### 必要なSecret・設定の変更（承認が必要）

| 対象 | 変更 |
| --- | --- |
| Worker `nobeoka-ugokasu-social-cron` | Secret `CLOUDFLARE_DEPLOY_HOOK_URL` を追加する（GitHubのSecretと同じ値。ソースコードやログには書かない） |
| 同Worker | KVの設定を追加する（再ビルドの記録用。既存の `SOCIAL_POSTS_KV` を共有するか、専用の名前空間を新しく作る） |
| 同Worker | コードを更新して `wrangler deploy` する（本番Workerの変更） |
| GitHub | 移行を確認した後、`refresh-social-posts.yml` の定期実行を止める（手動実行だけ残す） |
| （Aを採用する場合）新しいWorker `nobeoka-ugokasu-watchdog` | 作成・デプロイ、通知先のSecret、状態保存用のKV |

### 影響

- Facebookの3分ごとの同期は変えません。再ビルドの判定は同期の後に行い、判定や再ビルドが失敗しても同期には影響させません。
- GA4、YouTube、Googleフォーム、PR #12の個人情報対策には関係しません。
- 公開中のHTML（検索エンジン向け）へのSNS投稿の反映は、現在の「数時間〜20時間程度」から「最短20分程度」になる見込みです。

---

## 出典（2026-12-02に確認）

- Cloudflare Pagesの制限：https://developers.cloudflare.com/pages/platform/limits/ （Free：月500回のビルド、同時1件、1回の上限20分）
- Cloudflare Workersの制限：https://developers.cloudflare.com/workers/platform/limits/ （Free：1日10万リクエスト、Cronはアカウントで5つ、定期実行1回あたりCPU時間10ミリ秒）
- Workers KVの制限：https://developers.cloudflare.com/kv/platform/limits/ （Free：読み取り1日10万回、書き込み1日1,000回、容量1GB）
- デプロイフック：https://developers.cloudflare.com/pages/configuration/deploy-hooks/ （呼ぶたびに新しいビルドが始まる。URLは秘密情報として扱う）
- メール送信（Workers）：https://developers.cloudflare.com/email-service/api/send-emails/workers-api/ （送信元ドメインをCloudflareへ登録する必要がある）
