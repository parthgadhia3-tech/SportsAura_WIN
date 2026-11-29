import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { supabaseAdmin } from "./supabase-admin";

/**
 * Coupon partner connector (server only).
 *
 * For every right answer that earns a coupon, the database queues a row in
 * coupon_issues. This module claims due rows, calls the partner's API, reads
 * the coupon out of the reply and saves it for the player. Failed calls are
 * retried with backoff by the database. The issue id is sent as the
 * Idempotency-Key, so a retried call can never issue a second coupon.
 *
 * Partners receive only an anonymous player reference, never a name or number.
 */

export type Partner = {
  id: string;
  name: string;
  mode: "test" | "live";
  endpoint_url: string | null;
  auth_type: "none" | "bearer" | "header";
  auth_header: string;
  request_template: unknown;
  response_map: Record<string, string>;
  timeout_ms: number;
  is_active: boolean;
};
type Secrets = { api_key: string | null; signing_secret: string | null };
export type IssueVars = {
  reference_id: string;
  player_ref: string;
  campaign_ref: string;
  match_id: string;
  match_title: string;
  question_id: string;
  question: string;
  answered_at: string;
  timestamp: string;
};
export type Coupon = {
  code: string | null;
  link: string | null;
  title: string | null;
  description: string | null;
  expires_at: string | null;
  brand_name: string | null;
  brand_logo: string | null;
  offer: string | null;
  offer_detail: string | null;
  terms: string | null;
};
export type CallResult = {
  ok: boolean;
  status: number | null;
  body: unknown;
  coupon: Coupon;
  error: string | null;
  sent: { url: string | null; headers: Record<string, string>; body: unknown };
};

type Db = ReturnType<typeof supabaseAdmin>;

/** Replace {{name}} placeholders in every string of a JSON template. */
export function fillTemplate(t: unknown, vars: Record<string, string>): unknown {
  if (typeof t === "string") return t.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => vars[k] ?? "");
  if (Array.isArray(t)) return t.map((x) => fillTemplate(x, vars));
  if (t && typeof t === "object") return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, fillTemplate(v, vars)]));
  return t;
}

/** Read a value from a reply by a path like "data.coupons[0].code". */
export function pick(obj: unknown, path: string | undefined): string | null {
  if (!path) return null;
  let cur: unknown = obj;
  for (const part of path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (cur == null || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur == null) return null;
  return typeof cur === "string" ? cur : typeof cur === "number" || typeof cur === "boolean" ? String(cur) : JSON.stringify(cur);
}

/** Only public https hosts: no localhost, private networks or bare IPs. */
function safeUrl(raw: string | null): URL | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || isIP(h) || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return null;
    return u;
  } catch {
    return null;
  }
}

function toIso(v: string | null): string | null {
  if (!v) return null;
  const n = Number(v);
  const d = Number.isFinite(n) && /^\d+$/.test(v) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Call a partner once with the given values. Used by the queue and by "Test connection". */
export async function callPartner(p: Partner, s: Secrets | null, vars: IssueVars): Promise<CallResult> {
  const body = fillTemplate(p.request_template, vars as unknown as Record<string, string>);
  const empty: Coupon = {
    code: null, link: null, title: null, description: null, expires_at: null,
    brand_name: null, brand_logo: null, offer: null, offer_detail: null, terms: null,
  };

  // Test mode: no network call, a made-up coupon, so the whole flow can be tried before the partner is ready.
  if (p.mode === "test") {
    const code = "TEST-" + randomBytes(3).toString("hex").toUpperCase();
    const reply = {
      coupon_code: code,
      redeem_url: null,
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      brand: { name: "Crunch Box (test brand)", logo_url: null },
      offer: { headline: "20% OFF", detail: "on your first order" },
      terms: "Test mode: not a real coupon.",
    };
    return {
      ok: true,
      status: 200,
      body: reply,
      coupon: {
        ...empty,
        code,
        expires_at: reply.expires_at,
        brand_name: reply.brand.name,
        offer: reply.offer.headline,
        offer_detail: reply.offer.detail,
        terms: reply.terms,
      },
      error: null,
      sent: { url: null, headers: {}, body },
    };
  }

  const url = safeUrl(p.endpoint_url);
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "Idempotency-Key": vars.reference_id,
    "X-SportsAura-Timestamp": vars.timestamp,
  };
  if (s?.signing_secret) {
    headers["X-SportsAura-Signature"] = "sha256=" + createHmac("sha256", s.signing_secret).update(`${vars.timestamp}.${raw}`).digest("hex");
  }
  const shown = { ...headers };
  if (p.auth_type === "bearer" && s?.api_key) {
    headers.Authorization = `Bearer ${s.api_key}`;
    shown.Authorization = "Bearer ••••••";
  }
  if (p.auth_type === "header" && s?.api_key) {
    headers[p.auth_header] = s.api_key;
    shown[p.auth_header] = "••••••";
  }
  const sent = { url: url?.toString() ?? p.endpoint_url, headers: shown, body };
  if (!url) return { ok: false, status: null, body: null, coupon: empty, error: "The partner address must be a public https:// URL.", sent };
  if (p.auth_type !== "none" && !s?.api_key) return { ok: false, status: null, body: null, coupon: empty, error: "No API key saved for this partner.", sent };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), p.timeout_ms);
  try {
    const res = await fetch(url, { method: "POST", headers, body: raw, signal: ctl.signal, redirect: "error", cache: "no-store" });
    const text = (await res.text()).slice(0, 20000);
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      /* keep the text */
    }
    const m = p.response_map ?? {};
    const httpsOnly = (v: string | null) => (v && /^https:\/\/[^\s"'()<>]+$/.test(v) ? v : null);
    const coupon: Coupon = {
      code: pick(json, m.code),
      link: httpsOnly(pick(json, m.link)),
      title: pick(json, m.title),
      description: pick(json, m.description),
      expires_at: toIso(pick(json, m.expires_at)),
      brand_name: pick(json, m.brand_name),
      brand_logo: httpsOnly(pick(json, m.brand_logo)),
      offer: pick(json, m.offer),
      offer_detail: pick(json, m.offer_detail),
      terms: pick(json, m.terms),
    };
    if (!res.ok) return { ok: false, status: res.status, body: json, coupon, error: `Partner replied ${res.status}.`, sent };
    if (!coupon.code && !coupon.link)
      return { ok: false, status: res.status, body: json, coupon, error: "The reply had no coupon code or link at the mapped paths.", sent };
    return { ok: true, status: res.status, body: json, coupon, error: null, sent };
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? `No reply within ${p.timeout_ms / 1000} seconds.` : `Couldn't reach the partner: ${(e as Error).message}`;
    return { ok: false, status: null, body: null, coupon: empty, error: msg, sent };
  } finally {
    clearTimeout(timer);
  }
}

type Claimed = {
  id: string;
  partner_id: string;
  campaign_ref: string | null;
  player_ref: string;
  match_id: string;
  match_title: string;
  question_id: string;
  question: string;
  answered_at: string;
};

/** Work through due coupons. With userId, only that player's (their phone asks while waiting). */
export async function dispatchCoupons(db: Db, opts: { limit?: number; userId?: string } = {}) {
  const { data, error } = await db.rpc("claim_coupon_issues", { p_limit: opts.limit ?? 25, p_user: opts.userId ?? null });
  if (error) throw error;
  const rows = (data as Claimed[]) ?? [];
  if (!rows.length) return { sent: 0, issued: 0, failed: 0 };

  const ids = [...new Set(rows.map((r) => r.partner_id))];
  const [{ data: partners }, { data: secrets }] = await Promise.all([
    db.from("coupon_partners").select("*").in("id", ids),
    db.from("coupon_partner_secrets").select("partner_id, api_key, signing_secret").in("partner_id", ids),
  ]);
  const pMap = new Map(((partners as Partner[]) ?? []).map((p) => [p.id, p]));
  const sMap = new Map(((secrets as (Secrets & { partner_id: string })[]) ?? []).map((s) => [s.partner_id, s]));

  let issued = 0;
  let failed = 0;
  await Promise.all(
    rows.map(async (r) => {
      const p = pMap.get(r.partner_id);
      if (!p || !p.is_active) {
        failed++;
        await db.rpc("complete_coupon_issue", { p_id: r.id, p_ok: false, p_error: "Partner is switched off." });
        return;
      }
      const res = await callPartner(p, sMap.get(p.id) ?? null, {
        reference_id: r.id,
        player_ref: r.player_ref,
        campaign_ref: r.campaign_ref ?? "",
        match_id: r.match_id,
        match_title: r.match_title,
        question_id: r.question_id,
        question: r.question,
        answered_at: r.answered_at,
        timestamp: String(Math.floor(Date.now() / 1000)),
      });
      if (res.ok) issued++;
      else failed++;
      await db.rpc("complete_coupon_issue", {
        p_id: r.id,
        p_ok: res.ok,
        p_code: res.coupon.code,
        p_link: res.coupon.link,
        p_title: res.coupon.title,
        p_description: res.coupon.description,
        p_expires_at: res.coupon.expires_at,
        p_response: typeof res.body === "object" ? res.body : { text: res.body },
        p_error: res.error,
        p_brand_name: res.coupon.brand_name,
        p_brand_logo: res.coupon.brand_logo,
        p_offer: res.coupon.offer,
        p_offer_detail: res.coupon.offer_detail,
        p_terms: res.coupon.terms,
      });
    }),
  );
  return { sent: rows.length, issued, failed };
}
