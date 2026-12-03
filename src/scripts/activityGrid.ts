// 活動報告カードのグリッドへ、ページ読み込み後に取得したSNS投稿を差し込むための
// 共通処理です。トップページ・活動報告一覧ページの両方から使い、日付の新しい順を
// 保つ挿入位置の計算ロジックを1箇所にまとめています（文字列の単純比較ではなく、
// 必ず Date に変換してから比較します）。

/** グリッド内の既存カードが持つリンク先URL（重複判定用）の集合を作る */
export function getExistingActivityLinks(grid: HTMLElement): Set<string> {
  const set = new Set<string>();
  grid.querySelectorAll<HTMLAnchorElement>("[data-activity-card] a[href]").forEach((a) => {
    set.add(a.href);
  });
  return set;
}

/**
 * 最新のSNS投稿カードをグリッドへ反映する。
 * ・同じ投稿のカードが既にある場合：内容（画像・本文）が変わっていればカードを入れ替え、
 *   同じなら何もしない（ビルド時点の古い画像が残り続けることを防ぐ）
 * ・同じURLのカード（手動登録の活動報告など）がある場合：重複させない
 * ・どちらも無い場合：日付の新しい順の位置へ挿入する
 * 戻り値は、カードを追加・入れ替えした場合 true。
 */
export function upsertSocialPostCard(
  grid: HTMLElement,
  card: HTMLElement,
  permalink: string,
  knownLinks: Set<string>,
): boolean {
  const key = card.dataset.socialPostKey;
  const existing = key
    ? Array.from(grid.querySelectorAll<HTMLElement>("[data-social-post-key]")).find((el) => el.dataset.socialPostKey === key)
    : undefined;
  if (existing) {
    if (existing.dataset.socialSignature === card.dataset.socialSignature) return false;
    existing.replaceWith(card);
    return true;
  }
  if (knownLinks.has(permalink)) return false;
  insertActivityCardSorted(grid, card, card.dataset.date ?? "");
  knownLinks.add(permalink);
  return true;
}

/** SNSごとの直近の同期状態（/api/social-feed の status。"ok" | "error" | "not_configured"） */
type PlatformStatus = Readonly<Partial<Record<"facebook" | "instagram" | "threads", string>>>;

/**
 * ビルド時点のSNS投稿カードのうち、最新の同期結果に無くなったもの（SNSで削除された投稿、新しい投稿に押し出された投稿）の
 * キー（"platform:id"）を返す。次の再ビルドで公開中のHTMLから消える投稿を、表示時に先に取り除くために使う。
 * ・取り除くのは、そのSNSの直近の取得が成功している（status が "ok"）場合だけ。取得に失敗している・未設定のSNSの投稿は残す
 *   （一時的な障害で投稿が消えないようにするため。失敗中のSNSの投稿は同期結果にも引き継がれている）
 * ・手動登録の活動報告（data-social-post-key を持たないカード）は対象にしない
 */
export function staleSocialPostKeys(
  existingKeys: string[],
  posts: { platform: string; id: string }[],
  status: PlatformStatus,
): string[] {
  const latest = new Set(posts.map((post) => `${post.platform}:${post.id}`));
  return existingKeys.filter((key) => {
    const platform = key.slice(0, key.indexOf(":"));
    return status[platform as keyof PlatformStatus] === "ok" && !latest.has(key);
  });
}

/** グリッドから、最新の同期結果に無くなったSNS投稿カードを取り除く（staleSocialPostKeys の条件）。取り除いた件数を返す */
export function removeStaleSocialPostCards(
  grid: HTMLElement,
  posts: { platform: string; id: string }[],
  status: PlatformStatus,
): number {
  const cards = Array.from(grid.querySelectorAll<HTMLElement>("[data-social-post-key]"));
  const stale = new Set(staleSocialPostKeys(cards.map((card) => card.dataset.socialPostKey ?? ""), posts, status));
  let removed = 0;
  for (const card of cards) {
    if (stale.has(card.dataset.socialPostKey ?? "")) {
      card.remove();
      removed++;
    }
  }
  return removed;
}

/** 日付（ISO文字列）を基準に、新しい順を保ったままカードをグリッドへ挿入する */
export function insertActivityCardSorted(grid: HTMLElement, card: HTMLElement, dateIso: string) {
  const time = new Date(dateIso).getTime();
  const children = Array.from(grid.children) as HTMLElement[];
  const before = children.find((child) => {
    const childTime = child.dataset.date ? new Date(child.dataset.date).getTime() : 0;
    return childTime < time;
  });
  if (before) {
    grid.insertBefore(card, before);
  } else {
    grid.append(card);
  }
}
