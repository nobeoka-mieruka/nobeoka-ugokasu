// GA4へ送るイベントパラメータに、メールアドレス・電話番号・URLのパラメータなどの
// 個人情報や機微な値が混入しないことを確認するテストです（src/utils/analytics.ts）。
// テストで使うメールアドレス・電話番号は、実在しない例示用の値（example.com、0000）だけを使います。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { siteConfig } from "../../src/config/siteConfig";
import { seoConfig } from "../../src/config/seoConfig";
import {
  redactPersonalInfo,
  sanitizeLinkUrl,
  sanitizePageLocation,
  sanitizeParams,
  setAnalyticsConsent,
  trackEvent,
  trackOutboundClick,
} from "../../src/utils/analytics";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

const PAGE = `${siteConfig.siteUrl.replace(/\/$/, "")}/contact/?ref=abc#top`;

test("1. mailto: と tel: は宛先を送らず、種類だけにする", () => {
  assert.equal(sanitizeLinkUrl("mailto:someone@example.com?subject=hello"), "mailto:");
  assert.equal(sanitizeLinkUrl("MAILTO:someone@example.com"), "mailto:");
  assert.equal(sanitizeLinkUrl("tel:090-0000-0000"), "tel:");
});

test("2. http(s) のURLは、オリジン＋パスだけにする（クエリ・フラグメントを送らない）", () => {
  assert.equal(
    sanitizeLinkUrl("https://docs.google.com/forms/d/e/FORM/viewform?usp=pp_url&entry.1=someone@example.com#x"),
    "https://docs.google.com/forms/d/e/FORM/viewform",
  );
  assert.equal(sanitizeLinkUrl("/dialogue/?name=yamada#apply", PAGE), `${new URL(PAGE).origin}/dialogue/`);
  assert.equal(sanitizeLinkUrl("https://www.facebook.com/profile.php?id=1"), "https://www.facebook.com/profile.php");
});

test("3. http(s) 以外・解釈できない値は送らない", () => {
  assert.equal(sanitizeLinkUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeLinkUrl("data:text/html,abc"), "");
  assert.equal(sanitizeLinkUrl("not a url"), "");
});

test("4. 文字列中のメールアドレス・電話番号を伏せ字にする（日付は伏せない）", () => {
  assert.equal(redactPersonalInfo("連絡先 someone@example.com まで"), "連絡先 [email] まで");
  assert.equal(redactPersonalInfo("電話 090-0000-0000 / 0982-00-0000 / 09000000000"), "電話 [tel] / [tel] / [tel]");
  assert.equal(redactPersonalInfo("+81 90-0000-0000"), "[tel]");
  assert.equal(redactPersonalInfo("2026年11月28日 11/14 18:00〜"), "2026年11月28日 11/14 18:00〜");
});

test("5. 許可リスト外のキーは送らず、許可したキーも値を無害化する", () => {
  assert.deepEqual(
    sanitizeParams(
      {
        link_url: "mailto:someone@example.com",
        link_text: "someone@example.com に送る",
        page_path: "/contact/?email=someone@example.com",
        content_type: "top",
        email: "someone@example.com",
        value: 1,
      },
      PAGE,
    ),
    { link_url: "mailto:", link_text: "[email] に送る", page_path: "/contact/", content_type: "top" },
  );
  assert.equal(sanitizeParams({ email: "someone@example.com" }), undefined, "許可したキーが1つも無ければ送らない");
});

test("6. page_view のURLは utm_* 以外のクエリとフラグメントを取り除く", () => {
  assert.equal(
    sanitizePageLocation("https://nobeoka-ugokasu.pages.dev/voices/?utm_source=line&email=someone@example.com&utm_medium=social#form"),
    "https://nobeoka-ugokasu.pages.dev/voices/?utm_source=line&utm_medium=social",
  );
  assert.equal(sanitizePageLocation("https://nobeoka-ugokasu.pages.dev/"), "https://nobeoka-ugokasu.pages.dev/");
  assert.equal(
    sanitizePageLocation("https://nobeoka-ugokasu.pages.dev/?utm_campaign=090-0000-0000&utm_source=test@example.com"),
    "https://nobeoka-ugokasu.pages.dev/?utm_campaign=%5Btel%5D&utm_source=%5Bemail%5D",
    "utm_* の値に含まれるメールアドレス・電話番号も伏せる",
  );
  // 参照元（page_referrer）は sanitizeLinkUrl で「オリジン＋パス」だけにする
  assert.equal(
    sanitizeLinkUrl("https://nobeoka-ugokasu.pages.dev/voices/?name=test@example.com&tel=090-0000-0000#x"),
    "https://nobeoka-ugokasu.pages.dev/voices/",
  );
});

// ---- 実際の送信（trackEvent）を、本番ホストのブラウザ環境に見立てて確認する ----
const sent: unknown[][] = [];
const storage = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  location: { hostname: new URL(siteConfig.siteUrl).hostname, href: PAGE },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  },
  gtag: (...args: unknown[]) => void sent.push(args),
};

test("7. メールのリンク（contact_click）を押しても、宛先のアドレスはGA4へ送られない", () => {
  sent.length = 0;
  trackEvent("contact_click", { link_url: `mailto:${siteConfig.contact.office.email}` });
  assert.deepEqual(sent, [["event", "contact_click", { link_url: "mailto:" }]]);
  assert.ok(!JSON.stringify(sent).includes("@"), "@ を含む値が送られていない");
});

test("8. 外部リンクの計測（link_url・link_text）にも、個人情報やURLパラメータが残らない", () => {
  sent.length = 0;
  trackOutboundClick("voices_form_click", "https://docs.google.com/forms/d/e/FORM/viewform?entry.1=someone@example.com", "someone@example.com");
  assert.deepEqual(sent, [["event", "voices_form_click", { link_url: "https://docs.google.com/forms/d/e/FORM/viewform", link_text: "[email]" }]]);
});

test("9. アクセス解析を無効にすると送信せず、GA4公式の無効化フラグも立つ。有効に戻すと再び送る", () => {
  sent.length = 0;
  setAnalyticsConsent("denied");
  trackEvent("supporter_join_click", { link_url: "https://example.com/" });
  assert.equal(sent.length, 0);
  assert.equal((globalThis as unknown as { window: Record<string, unknown> }).window[`ga-disable-${seoConfig.ga4Id}`], true);
  setAnalyticsConsent("granted");
  trackEvent("supporter_join_click", { link_url: "https://example.com/" });
  assert.equal(sent.length, 1);
});

test("10. プライバシーポリシー：実態と異なる記載が無く、各フォームの取得情報と目的を掲載している", () => {
  const source = readFileSync("src/pages/privacy.astro", "utf8");
  assert.ok(!source.includes("IPアドレスの匿名化を行います"), "GA4の仕様と異なる記載が無い");
  assert.ok(!/氏名、詳しい住所、電話番号、勤務先、学校名、政党支持、候補者への支持・不支持、投票先などを必須で取得することはありません/.test(source));
  for (const name of ["メールでのお問い合わせ", "みんなの声（ご意見・ご提案フォーム）", "みんなの声ポスト", "後援会入会申込フォーム", "意見交換会 参加申込フォーム"]) {
    assert.ok(source.includes(name), name);
  }
  assert.ok(source.includes("policies.google.com/technologies/partner-sites"), "Googleのパートナーサイトのページへのリンク");
  assert.ok(source.includes("cfPagesWebAnalyticsEnabled"), "Cloudflare Pagesで有効にした解析も「利用中」と表示する");
  assert.ok(!source.includes("権限を持つ担当者に限ります"), "共有権限が未確認のため、閲覧者の範囲を断定しない");
  assert.ok(source.includes("回答データは一般に公開しません"), "回答の非公開（結果の概要が未ログインで閲覧できないことを確認済み）は維持する");
});

console.log(`\n${passed}件のテストに合格しました。`);
