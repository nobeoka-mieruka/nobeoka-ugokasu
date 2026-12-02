// Google Analytics 4（gtag.js）まわりの共通ロジックです。
// 実際のタグ読み込み・自動クリック計測の初期化は src/scripts/analyticsBootstrap.ts が行い、
// このモジュールはページ内のどこからでも安全に呼び出せる小さな関数だけを提供します。
//
// 方針：
// - 本番ホスト（siteConfig.siteUrl）以外（localhost・Cloudflare Pagesのプレビューデプロイ等）
//   では絶対に計測しない
// - 訪問者がアクセス解析を無効にしている場合は送信しない
// - window.gtag が読み込まれていない場合もエラーにしない
// - 送信するイベントパラメータは許可リストに含まれるものだけ（個人情報の混入を防ぐ）

import { siteConfig } from "../config/siteConfig";
import { seoConfig } from "../config/seoConfig";

const CONSENT_STORAGE_KEY = "analytics-consent";
export type AnalyticsConsent = "granted" | "denied";

function getProductionHostname(): string {
  try {
    return new URL(siteConfig.siteUrl).hostname;
  } catch {
    return "";
  }
}

/** 現在のホストが本番ドメインかどうか（localhost・Cloudflare Pagesのプレビューは含まれない） */
export function isProductionHost(): boolean {
  if (typeof window === "undefined") return false;
  const productionHostname = getProductionHostname();
  return productionHostname !== "" && window.location.hostname === productionHostname;
}

/** 保存されているアクセス解析の同意状態。未設定の場合は"granted"（既定で計測する）扱い */
export function getAnalyticsConsent(): AnalyticsConsent {
  if (typeof window === "undefined") return "granted";
  try {
    return window.localStorage.getItem(CONSENT_STORAGE_KEY) === "denied" ? "denied" : "granted";
  } catch {
    return "granted";
  }
}

/** アクセス解析の同意状態を保存し、GA4公式の無効化フラグ（ga-disable-<ID>）も同期する */
export function setAnalyticsConsent(value: AnalyticsConsent): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, value);
  } catch {
    // プライベートモード等でlocalStorageが使えない場合は何もしない（サイト利用は継続できる）
  }
  if (seoConfig.ga4Id) {
    window[`ga-disable-${seoConfig.ga4Id}`] = value === "denied";
  }
}

/** 実際にGA4へ送信してよい状態かどうか（本番ホスト・同意あり・gtag読み込み済みのすべてを満たす） */
export function isAnalyticsEnabled(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(seoConfig.ga4Id) &&
    isProductionHost() &&
    getAnalyticsConsent() !== "denied" &&
    typeof window.gtag === "function"
  );
}

/** イベントパラメータとして送信してよいキーのみを通す許可リスト（個人情報の誤送信を防ぐ） */
const ALLOWED_PARAM_KEYS = new Set(["page_path", "link_url", "link_text", "content_type", "activity_source"]);

/** URLとして扱い、クエリ・フラグメントを取り除くパラメータ */
const URL_PARAM_KEYS = new Set(["link_url", "page_path"]);

/** ページURL（page_location）に残してよいクエリ（流入元の把握に使う utm_* のみ） */
const ALLOWED_PAGE_QUERY_KEYS = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]);

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// 電話番号らしい並び（0から始まる10〜11桁。ハイフン・空白区切り、+81 形式も含む）。日付（2026年11月28日 等）は対象外。
const PHONE_PATTERN = /(?:\+81[\s-]?|0)\d{1,4}[\s-]?\d{1,4}[\s-]?\d{3,4}(?!\d)/g;

type EventParams = Record<string, string | number | boolean>;

/** 文字列中のメールアドレス・電話番号らしい部分を伏せ字にする（GA4へ個人情報を送らないため） */
export function redactPersonalInfo(text: string): string {
  return text.replace(EMAIL_PATTERN, "[email]").replace(PHONE_PATTERN, "[tel]");
}

/**
 * GA4へ送るリンク先URLを、個人情報や機微な値を含まない形にする。
 * ・mailto: / tel: は宛先を送らず、種類（"mailto:" / "tel:"）だけにする
 * ・http(s) は「オリジン＋パス」だけにし、クエリ（?以降）とフラグメント（#以降）を送らない
 * ・それ以外の形式や解釈できない値は空文字にする
 */
export function sanitizeLinkUrl(value: string, base?: string): string {
  const trimmed = value.trim();
  if (/^mailto:/i.test(trimmed)) return "mailto:";
  if (/^tel:/i.test(trimmed)) return "tel:";
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return redactPersonalInfo(`${url.origin}${url.pathname}`);
  } catch {
    return "";
  }
}

/** ページの表示（page_view）で送るURL。utm_* 以外のクエリとフラグメントを取り除く */
export function sanitizePageLocation(href: string): string {
  try {
    const url = new URL(href);
    const kept = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      if (ALLOWED_PAGE_QUERY_KEYS.has(key)) kept.append(key, redactPersonalInfo(value));
    }
    const query = kept.toString();
    return `${url.origin}${url.pathname}${query ? `?${query}` : ""}`;
  } catch {
    return "";
  }
}

/** 許可リストのキーだけを通し、URL・文字列の値から個人情報を取り除く */
export function sanitizeParams(params?: EventParams, base?: string): EventParams | undefined {
  if (!params) return undefined;
  const safe: EventParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (!ALLOWED_PARAM_KEYS.has(key)) continue;
    if (typeof value !== "string") {
      safe[key] = value;
    } else if (URL_PARAM_KEYS.has(key)) {
      const url = sanitizeLinkUrl(value, base);
      // page_path はパスだけを送る（オリジンを除く）
      const sent = key === "page_path" ? url.replace(/^https?:\/\/[^/]+/, "") : url;
      if (sent) safe[key] = sent;
    } else {
      safe[key] = redactPersonalInfo(value).slice(0, 100);
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

/** GA4イベントを送信する。計測が無効な状況では常に安全に何もしない */
export function trackEvent(eventName: string, params?: EventParams): void {
  if (!isAnalyticsEnabled()) return;
  window.gtag?.("event", eventName, sanitizeParams(params, window.location.href));
}

/** 外部リンククリック計測の簡易ラッパー（link_url / link_text のみを付与する） */
export function trackOutboundClick(eventName: string, linkUrl: string, linkText?: string): void {
  trackEvent(eventName, {
    link_url: linkUrl,
    ...(linkText ? { link_text: linkText.slice(0, 100) } : {}),
  });
}
