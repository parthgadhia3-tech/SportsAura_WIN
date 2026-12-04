"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/copy";
import { ImageUpload } from "./ImageUpload";
import { CouponCard, type MyCoupon } from "@/components/patron/Coupons";
import { validity, ValidityBadge } from "./CouponDashboard";
import { isAdmitadExport } from "@/lib/couponFeed";

/* ---------------------------------------------------------------- types */
type Partner = {
  id: string;
  name: string;
  logo_url: string | null;
  mode: "test" | "live";
  endpoint_url: string | null;
  auth_type: "none" | "bearer" | "header";
  auth_header: string;
  request_template: unknown;
  response_map: Record<string, string>;
  timeout_ms: number;
  is_active: boolean;
};
type Campaign = {
  id: string;
  match_id: string | null;
  partner_id: string | null;
  ends_at: string | null;
  source: "partner" | "direct";
  brand_name: string | null;
  brand_logo_url: string | null;
  offer_headline: string | null;
  offer_detail: string | null;
  terms: string | null;
  redeem_url: string | null;
  code_mode: "shared" | "unique" | "none" | null;
  shared_code: string | null;
  starts_at?: string | null;
  feed_status?: "valid" | "removed" | "invalid" | null;
  ext_source?: string | null;
  title: string;
  campaign_ref: string | null;
  per_player_cap: number | null;
  total_cap: number | null;
  is_active: boolean;
};
type Stat = { campaign_id: string; title?: string; partner?: string; issued: number; pending: number; failed: number; last_error: string | null; codes_left: number | null; clicks?: number };
type TestResult = {
  ok: boolean;
  status: number | null;
  body: unknown;
  coupon: Record<string, string | null>;
  error: string | null;
  sent: { url: string | null; headers: Record<string, string>; body: unknown };
};

const PLACEHOLDERS: [string, string][] = [
  ["{{reference_id}}", "Unique id of this coupon request. Also sent as the Idempotency-Key header, so a retry never issues twice."],
  ["{{player_ref}}", "Anonymous player id (sa_…). Same for a player across events. No name or number."],
  ["{{campaign_ref}}", "The partner's campaign or offer id, set per event."],
  ["{{match_title}}", "Event name, e.g. IND vs WI, 1st T20I."],
  ["{{match_id}}", "Event id."],
  ["{{question_id}}", "Question id."],
  ["{{question}}", "Question text."],
  ["{{answered_at}}", "When the player answered (ISO time)."],
  ["{{timestamp}}", "Unix seconds when the request is sent (also signed)."],
];
const MAP_FIELDS: [string, string, boolean][] = [
  ["code", "Coupon code", true],
  ["link", "Redeem link (https)", false],
  ["brand_name", "Brand name", false],
  ["brand_logo", "Brand logo URL (https)", false],
  ["offer", "Offer headline (e.g. 20% OFF)", false],
  ["offer_detail", "Offer detail (e.g. on your first order)", false],
  ["terms", "Terms", false],
  ["expires_at", "Expiry date", false],
];

function useStatus() {
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  return {
    ok: (text: string) => {
      setMsg({ text, bad: false });
      setTimeout(() => setMsg(null), 3000);
    },
    fail: (e: unknown) => setMsg({ text: typeof e === "string" ? e : friendlyError(e), bad: true }),
    node: msg ? (
      <p className={`rounded-lg px-4 py-2 text-sm font-medium ${msg.bad ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-900"}`} role="status">
        {msg.text}
      </p>
    ) : null,
  };
}

function Panel({ title, intro, aside, children }: { title: string; intro?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-bold">{title}</h2>
        {aside}
      </div>
      {intro && <p className="mb-4 mt-1 text-sm text-[#5b6865]">{intro}</p>}
      {!intro && <div className="h-3" />}
      {children}
    </section>
  );
}

async function staffFetch(path: string, body: unknown) {
  const { data } = await supabase().auth.getSession();
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, body: await res.json().catch(() => ({})) };
}

/** Ask the server to send queued coupons now (after settling a question). Fire and forget. */
export function sendQueuedCoupons() {
  staffFetch("/api/coupons/dispatch", {}).catch(() => undefined);
}

/* ================================================================ partners (Common functions) */
export function CouponPartnersPanel({ isAdmin }: { isAdmin: boolean }) {
  const [partners, setPartners] = useState<Partner[]>([]);
  const [editing, setEditing] = useState<Partner | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(async () => {
    const { data } = await supabase().from("coupon_partners").select("*").order("created_at");
    setPartners((data as Partner[]) ?? []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="flex flex-col gap-5">
      <Panel
        title="Coupon partners"
        intro="Companies that issue coupons through their API, such as JioCoupons. For every right answer in an event with coupons switched on, SportsAura calls the partner's API from our server and the coupon goes straight to the player's Rewards. Partners only ever get an anonymous player id."
        aside={isAdmin && !creating && !editing ? <button className="btn btn-dark" onClick={() => setCreating(true)}>+ Add partner</button> : null}
      >
        <table className="w-full text-sm">
          <thead className="text-left text-[#5b6865]">
            <tr><th className="py-1">Partner</th><th>Mode</th><th>Endpoint</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {partners.map((p) => (
              <tr key={p.id} className="border-t border-[#eef1ef]">
                <td className="py-2">
                  <span className="flex items-center gap-2 font-semibold">
                    {p.logo_url && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.logo_url} alt="" className="h-6 w-auto max-w-12 object-contain" />
                    )}
                    {p.name}
                  </span>
                </td>
                <td>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${p.mode === "live" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
                    {p.mode === "live" ? "Live API" : "Test mode"}
                  </span>
                </td>
                <td className="max-w-64 truncate text-[#5b6865]">{p.endpoint_url ?? "–"}</td>
                <td>{p.is_active ? "On" : "Paused"}</td>
                <td className="text-right">
                  {isAdmin && <button className="btn btn-line !py-1" onClick={() => { setCreating(false); setEditing(p); }}>Edit</button>}
                </td>
              </tr>
            ))}
            {partners.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-[#5b6865]">No partners yet. Add one in Test mode to try the flow before the partner&apos;s API is ready.</td></tr>}
          </tbody>
        </table>
        {!isAdmin && <p className="mt-3 text-xs text-[#5b6865]">Only admins can add or change partners.</p>}
      </Panel>
      {(creating || editing) && (
        <PartnerEditor
          key={editing?.id ?? "new"}
          initial={editing}
          onDone={() => {
            setCreating(false);
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

const DEFAULT_TEMPLATE = {
  reference_id: "{{reference_id}}",
  user_ref: "{{player_ref}}",
  campaign: "{{campaign_ref}}",
  event: { match: "{{match_title}}", question_id: "{{question_id}}", answered_at: "{{answered_at}}" },
};
const DEFAULT_MAP = {
  code: "coupon_code",
  link: "redeem_url",
  brand_name: "brand.name",
  brand_logo: "brand.logo_url",
  offer: "offer.headline",
  offer_detail: "offer.detail",
  terms: "terms",
  expires_at: "expires_at",
};

function PartnerEditor({ initial, onDone }: { initial: Partner | null; onDone: () => void }) {
  const [f, setF] = useState({
    name: initial?.name ?? "",
    logo_url: initial?.logo_url ?? null,
    mode: initial?.mode ?? ("test" as "test" | "live"),
    endpoint_url: initial?.endpoint_url ?? "",
    auth_type: initial?.auth_type ?? ("bearer" as Partner["auth_type"]),
    auth_header: initial?.auth_header ?? "x-api-key",
    template: JSON.stringify(initial?.request_template ?? DEFAULT_TEMPLATE, null, 2),
    map: { ...DEFAULT_MAP, ...(initial?.response_map ?? {}) } as Record<string, string>,
    timeout_ms: initial?.timeout_ms ?? 8000,
    is_active: initial?.is_active ?? true,
  });
  const [apiKey, setApiKey] = useState("");
  const [signing, setSigning] = useState("");
  const [secretState, setSecretState] = useState<{ has_api_key: boolean; has_signing_secret: boolean } | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const s = useStatus();

  useEffect(() => {
    if (!initial) return;
    supabase().rpc("partner_secret_status", { p_partner: initial.id }).then(({ data }) => setSecretState(((data as { has_api_key: boolean; has_signing_secret: boolean }[]) ?? [])[0] ?? null));
  }, [initial]);

  async function save(e?: React.FormEvent): Promise<string | null> {
    e?.preventDefault();
    let tpl: unknown;
    try {
      tpl = JSON.parse(f.template);
    } catch {
      s.fail("The request body isn't valid JSON. Check commas and quotes.");
      return null;
    }
    if (f.mode === "live" && !/^https:\/\//.test(f.endpoint_url.trim())) {
      s.fail("A live partner needs its https:// API address.");
      return null;
    }
    if (!f.map.code && !f.map.link) {
      s.fail("Map at least the coupon code or the redeem link.");
      return null;
    }
    const row = {
      name: f.name.trim(),
      logo_url: f.logo_url,
      mode: f.mode,
      endpoint_url: f.endpoint_url.trim() || null,
      auth_type: f.auth_type,
      auth_header: f.auth_header.trim() || "x-api-key",
      request_template: tpl,
      response_map: Object.fromEntries(Object.entries(f.map).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
      timeout_ms: f.timeout_ms,
      is_active: f.is_active,
    };
    const sb = supabase();
    const { data, error } = initial ? await sb.from("coupon_partners").update(row).eq("id", initial.id).select().single() : await sb.from("coupon_partners").insert(row).select().single();
    if (error) {
      s.fail(error.message.includes("auth_header") ? "Header name can only use letters, numbers and dashes." : error);
      return null;
    }
    const id = (data as Partner).id;
    if (apiKey || signing) {
      const { error: kErr } = await sb.rpc("set_partner_secrets", { p_partner: id, p_api_key: apiKey || null, p_signing_secret: signing || null });
      if (kErr) {
        s.fail(kErr);
        return null;
      }
      setApiKey("");
      setSigning("");
      setSecretState((x) => ({ has_api_key: Boolean(apiKey) || Boolean(x?.has_api_key), has_signing_secret: Boolean(signing) || Boolean(x?.has_signing_secret) }));
    }
    s.ok("Partner saved.");
    return id;
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    const id = await save();
    if (!id) return setTesting(false);
    const { ok, body } = await staffFetch("/api/coupons/test", { partner_id: id });
    setTesting(false);
    if (!ok) return s.fail(String(body.error ?? "Test failed."));
    setTest(body as TestResult);
  }

  async function clearKey(which: "api" | "signing") {
    if (!initial) return;
    await supabase().rpc("set_partner_secrets", { p_partner: initial.id, p_api_key: which === "api" ? "" : null, p_signing_secret: which === "signing" ? "" : null });
    setSecretState((x) => (x ? { ...x, [which === "api" ? "has_api_key" : "has_signing_secret"]: false } : x));
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
      <Panel title={initial ? `Edit partner: ${initial.name}` : "New coupon partner"}>
        <form onSubmit={(e) => { void save(e).then((id) => id && onDone()); }} className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Partner name<input required minLength={2} maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. JioCoupons" /></label>
            <label>
              Mode
              <select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as "test" | "live" })}>
                <option value="test">Test mode (made-up coupons, no API call)</option>
                <option value="live">Live API (calls the partner)</option>
              </select>
            </label>
          </div>
          <ImageUpload kind="logo" label="Partner logo (shown next to the coupon)" value={f.logo_url} onChange={(u) => setF({ ...f, logo_url: u })} />

          <fieldset className="flex flex-col gap-3 rounded-lg border border-[#d8dedb] p-3">
            <legend className="px-1 text-sm font-bold">Their API</legend>
            <label>API address (POST, https)<input type="url" value={f.endpoint_url} onChange={(e) => setF({ ...f, endpoint_url: e.target.value })} placeholder="https://api.partner.com/v1/coupons/issue" /></label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label>
                How to send the key
                <select value={f.auth_type} onChange={(e) => setF({ ...f, auth_type: e.target.value as Partner["auth_type"] })}>
                  <option value="bearer">Authorization: Bearer key</option>
                  <option value="header">Custom header</option>
                  <option value="none">No key</option>
                </select>
              </label>
              {f.auth_type === "header" && <label>Header name<input value={f.auth_header} onChange={(e) => setF({ ...f, auth_header: e.target.value })} placeholder="x-api-key" /></label>}
              <label>
                Wait for reply
                <select value={f.timeout_ms} onChange={(e) => setF({ ...f, timeout_ms: Number(e.target.value) })}>
                  {[3000, 5000, 8000, 12000, 20000].map((t) => <option key={t} value={t}>{t / 1000} seconds</option>)}
                </select>
              </label>
            </div>
            {f.auth_type !== "none" && (
              <label>
                API key {secretState?.has_api_key && <span className="font-normal text-emerald-700">(saved{" "}
                  <button type="button" className="underline" onClick={() => clearKey("api")}>remove</button>)</span>}
                <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={secretState?.has_api_key ? "Leave empty to keep the saved key" : "Paste the key the partner gave you"} />
              </label>
            )}
            <label>
              Signing secret (optional) {secretState?.has_signing_secret && <span className="font-normal text-emerald-700">(saved{" "}
                <button type="button" className="underline" onClick={() => clearKey("signing")}>remove</button>)</span>}
              <input type="password" autoComplete="off" value={signing} onChange={(e) => setSigning(e.target.value)} placeholder="If set, every request carries X-SportsAura-Signature" />
            </label>
            <p className="text-xs text-[#5b6865]">Keys are stored on the server only. Nobody can read them back here, including admins.</p>
          </fieldset>

          <fieldset className="flex flex-col gap-2 rounded-lg border border-[#d8dedb] p-3">
            <legend className="px-1 text-sm font-bold">What we send (request body)</legend>
            <textarea rows={9} className="font-mono text-xs" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} spellCheck={false} />
            <details className="text-xs text-[#3b4745]">
              <summary className="cursor-pointer font-semibold">Placeholders you can use</summary>
              <table className="mt-2 w-full">
                <tbody>
                  {PLACEHOLDERS.map(([k, v]) => (
                    <tr key={k} className="border-t border-[#eef1ef] align-top"><td className="py-1 pr-3 font-mono">{k}</td><td className="py-1">{v}</td></tr>
                  ))}
                </tbody>
              </table>
            </details>
          </fieldset>

          <fieldset className="flex flex-col gap-2 rounded-lg border border-[#d8dedb] p-3">
            <legend className="px-1 text-sm font-bold">Where the coupon is in their reply</legend>
            <p className="text-xs text-[#5b6865]">Path in the JSON reply, for example <span className="font-mono">data.coupon.code</span> or <span className="font-mono">coupons[0].code</span>. Use Test connection to see their reply.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {MAP_FIELDS.map(([k, label, req]) => (
                <label key={k}>
                  {label}
                  {req && <span className="text-red-700"> *</span>}
                  <input className="font-mono" value={f.map[k] ?? ""} onChange={(e) => setF({ ...f, map: { ...f.map, [k]: e.target.value } })} />
                </label>
              ))}
            </div>
          </fieldset>

          <label className="!flex items-center gap-2 !font-normal">
            <input type="checkbox" className="!mt-0 !w-auto" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />
            Partner is on (untick to pause every campaign that uses it)
          </label>

          <div className="flex flex-wrap gap-2">
            <button className="btn btn-dark">Save partner</button>
            <button type="button" className="btn btn-go" onClick={runTest} disabled={testing}>
              {testing ? "Testing…" : "Save and test connection"}
            </button>
            <button type="button" className="btn btn-line ml-auto" onClick={onDone}>Close</button>
          </div>
          {s.node}
        </form>
      </Panel>

      <Panel title="Test connection" intro="Sends one sample right answer to the partner and shows exactly what went out and what came back. Nothing is saved and no player gets a coupon.">
        {!test ? (
          <p className="text-sm text-[#5b6865]">Press &quot;Save and test connection&quot; to try it.</p>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <p className={`rounded-lg px-3 py-2 font-semibold ${test.ok ? "bg-emerald-100 text-emerald-900" : "bg-red-100 text-red-800"}`}>
              {test.ok ? "Working: a coupon came back." : `Not working: ${test.error}`}
              {test.status != null && <span className="font-normal"> (HTTP {test.status})</span>}
            </p>
            {test.ok && (
              <div className="brand-canvas rounded-xl p-4">
                <CouponCard c={previewCoupon({ ...test.coupon }, "Partner")} />
              </div>
            )}
            <div className="rounded-lg border border-[#eef1ef] p-3">
              <p className="mb-1 font-bold">Coupon we read</p>
              {MAP_FIELDS.map(([k, label]) => (
                <p key={k} className="flex justify-between gap-3 border-t border-[#f3f5f4] py-1">
                  <span className="text-[#5b6865]">{label}</span>
                  <span className="break-all text-right font-mono">{test.coupon[k] ?? "–"}</span>
                </p>
              ))}
            </div>
            <details open={!test.ok}>
              <summary className="cursor-pointer font-bold">What we sent</summary>
              <pre className="mt-1 max-h-60 overflow-auto rounded bg-[#f3f5f4] p-2 text-xs">{JSON.stringify(test.sent, null, 2)}</pre>
            </details>
            <details open={!test.ok}>
              <summary className="cursor-pointer font-bold">Their reply</summary>
              <pre className="mt-1 max-h-72 overflow-auto rounded bg-[#f3f5f4] p-2 text-xs">{typeof test.body === "string" ? test.body : JSON.stringify(test.body, null, 2)}</pre>
            </details>
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ================================================================ campaigns (per event) */

/** Build a coupon for the live preview from form values. */
function previewCoupon(v: Record<string, string | null | undefined>, fallbackBrand: string): MyCoupon {
  return {
    id: "preview",
    status: "issued",
    code: v.code || "CRUNCH20",
    link: v.link || "https://example.com",
    brand_name: v.brand_name || fallbackBrand,
    brand_logo: v.brand_logo || null,
    offer: v.offer || "20% OFF",
    offer_detail: v.offer_detail ?? "on your first order",
    terms: v.terms ?? "Min order ₹299. One use per account.",
    expires_at: v.expires_at || new Date(Date.now() + 30 * 86400000).toISOString(),
    created_at: "",
    issued_at: "",
    question_id: "",
    match_title: "",
    issued_by: v.issued_by ?? null,
  };
}

const EMPTY_FORM = {
  source: "partner" as "partner" | "direct",
  partner_id: "",
  title: "",
  campaign_ref: "",
  per_player_cap: "",
  total_cap: "",
  brand_name: "",
  brand_logo_url: null as string | null,
  offer_headline: "",
  offer_detail: "",
  terms: "",
  redeem_url: "",
  code_mode: "shared" as "shared" | "unique",
  shared_code: "",
  codes: "",
  ends_at: "",
};

/** Always-on coupons: every right answer in any match without its own event coupons. */
export function CouponBucketPanel() {
  return <EventCoupons matchId={null} />;
}

export function EventCoupons({ matchId }: { matchId: string | null }) {
  const bucket = matchId === null;
  const [partners, setPartners] = useState<Partner[]>([]);
  const [camps, setCamps] = useState<Campaign[]>([]);
  const [stats, setStats] = useState<Record<string, Stat>>({});
  const [f, setF] = useState(EMPTY_FORM);
  const [adding, setAdding] = useState(false);
  const [moreCodes, setMoreCodes] = useState<{ id: string; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [feedCount, setFeedCount] = useState<{ live: number; all: number } | null>(null);
  const s = useStatus();

  const load = useCallback(async () => {
    const sb = supabase();
    const [{ data: p }, { data: c }, { data: st }] = await Promise.all([
      sb.from("coupon_partners").select("*").order("name"),
      bucket
        ? sb.from("coupon_campaigns").select("*").is("match_id", null).is("ext_source", null).order("created_at")
        : sb.from("coupon_campaigns").select("*").eq("match_id", matchId).order("created_at"),
      bucket ? sb.rpc("bucket_stats") : sb.rpc("coupon_stats", { p_match: matchId }),
    ]);
    if (bucket) {
      const { data: fc } = await sb.from("coupon_campaigns").select("is_active, starts_at, ends_at, feed_status").is("match_id", null).not("ext_source", "is", null).limit(5000);
      const list = (fc as Pick<Campaign, "is_active" | "starts_at" | "ends_at" | "feed_status">[]) ?? [];
      setFeedCount({ all: list.length, live: list.filter((x) => ["live", "ending"].includes(validity({ is_active: x.is_active, starts_at: x.starts_at ?? null, ends_at: x.ends_at, feed_status: x.feed_status ?? null }).key)).length });
    }
    setPartners((p as Partner[]) ?? []);
    setCamps((c as Campaign[]) ?? []);
    setStats(Object.fromEntries(((st as Partial<Stat>[]) ?? []).map((x) => [x.campaign_id, { pending: 0, failed: 0, last_error: null, issued: 0, codes_left: null, ...x } as Stat])));
  }, [matchId, bucket]);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const codeList = f.codes.split(/[\n,;]+/).map((x) => x.trim()).filter((x) => x.length >= 3);
  const set = (patch: Partial<typeof EMPTY_FORM>) => setF((x) => ({ ...x, ...patch }));
  const partner = partners.find((p) => p.id === f.partner_id);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const direct = f.source === "direct";
    if (!direct && !f.partner_id) return s.fail("Pick the coupons team.");
    if (direct && (!f.brand_name.trim() || !f.offer_headline.trim())) return s.fail("Add the brand name and the offer headline.");
    if (direct && f.code_mode === "shared" && f.shared_code.trim().length < 3) return s.fail("Add the coupon code the brand gave you.");
    if (direct && f.code_mode === "unique" && codeList.length === 0) return s.fail("Paste the brand's codes, one per line.");
    const sb = supabase();
    const { data, error } = await sb
      .from("coupon_campaigns")
      .insert({
        match_id: matchId,
        source: f.source,
        partner_id: direct ? null : f.partner_id,
        title: (f.title.trim() || (direct ? `${f.brand_name.trim()} ${f.offer_headline.trim()}` : partner?.name ?? "Coupon")).slice(0, 80),
        campaign_ref: direct ? null : f.campaign_ref.trim() || null,
        per_player_cap: f.per_player_cap ? Number(f.per_player_cap) : null,
        total_cap: f.total_cap ? Number(f.total_cap) : null,
        brand_name: f.brand_name.trim() || null,
        brand_logo_url: f.brand_logo_url,
        offer_headline: f.offer_headline.trim() || null,
        offer_detail: f.offer_detail.trim() || null,
        terms: f.terms.trim() || null,
        redeem_url: f.redeem_url.trim() || null,
        code_mode: direct ? f.code_mode : null,
        shared_code: direct && f.code_mode === "shared" ? f.shared_code.trim() : null,
        ends_at: f.ends_at ? new Date(`${f.ends_at}T23:59:59+05:30`).toISOString() : null,
      })
      .select()
      .single();
    if (error) return s.fail(error.message.includes("redeem_url") ? "The redeem link must start with https://" : error);
    if (direct && f.code_mode === "unique") {
      const { data: n, error: cErr } = await sb.rpc("add_coupon_codes", { p_campaign: (data as Campaign).id, p_codes: codeList });
      if (cErr) return s.fail(cErr);
      s.ok(`Coupons on. ${n} codes added.`);
    } else s.ok(bucket ? "Added to the coupon bucket." : "Coupons switched on for this event.");
    setF(EMPTY_FORM);
    setAdding(false);
    load();
  }

  async function toggle(c: Campaign) {
    await supabase().from("coupon_campaigns").update({ is_active: !c.is_active }).eq("id", c.id);
    load();
  }

  async function addMore() {
    if (!moreCodes) return;
    const list = moreCodes.text.split(/[\n,;]+/).map((x) => x.trim()).filter((x) => x.length >= 3);
    const { data, error } = await supabase().rpc("add_coupon_codes", { p_campaign: moreCodes.id, p_codes: list });
    if (error) return s.fail(error);
    s.ok(`${data ?? 0} codes added.`);
    setMoreCodes(null);
    load();
  }

  async function retry() {
    if (!matchId) return;
    const { data, error } = await supabase().rpc("retry_coupon_issues", { p_match: matchId });
    if (error) return s.fail(error);
    sendQueuedCoupons();
    s.ok(`${data ?? 0} failed coupons queued again.`);
    setTimeout(load, 3000);
  }

  const anyFailed = Object.values(stats).some((x) => x.failed > 0);
  const preview = previewCoupon(
    f.source === "direct"
      ? {
          brand_name: f.brand_name,
          brand_logo: f.brand_logo_url,
          offer: f.offer_headline,
          offer_detail: f.offer_detail || null,
          terms: f.terms || null,
          code: f.code_mode === "shared" ? f.shared_code : codeList[0],
          link: f.redeem_url,
        }
      : {
          brand_name: f.brand_name || "Brand from the partner",
          brand_logo: f.brand_logo_url,
          offer: f.offer_headline || "20% OFF",
          offer_detail: f.offer_detail || "on your first order",
          issued_by: partner?.name ?? null,
        },
    "Brand name",
  );

  const choice = (key: "partner" | "direct", title: string, body: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={f.source === key}
      onClick={() => set({ source: key })}
      className={`rounded-xl border-2 p-3 text-left ${f.source === key ? "border-[#17201f] bg-[#f3f5f4]" : "border-[#d8dedb]"}`}
    >
      <span className="block font-bold">{title}</span>
      <span className="mt-0.5 block text-xs text-[#5b6865]">{body}</span>
    </button>
  );

  return (
    <Panel
      title={bucket ? "Coupon bucket" : "Coupons for right answers"}
      intro={
        bucket
          ? "Always-on coupons. Every right answer in any event wins one, unless that event has its own coupons (sponsors always come first). Brands rotate so players get variety. Add offers one by one, or many at once with Bulk import."
          : "Every right answer in this event wins a coupon, shown on the player's result and saved in Rewards. Add more than one to rotate brands. If you add none here, the coupon bucket is used. Changes apply straight away, even during the event."
      }
      aside={
        <span className="flex gap-2">
          {anyFailed && !bucket && <button className="btn btn-line !py-1" onClick={retry}>Retry failed</button>}
          {bucket && !adding && !importing && <button className="btn btn-line !py-1" onClick={() => setImporting(true)}>Bulk import</button>}
          {!adding && !importing && <button className="btn btn-dark !py-1" onClick={() => setAdding(true)}>+ Add coupons</button>}
        </span>
      }
    >
      {bucket && feedCount && feedCount.all > 0 && (
        <p className="mb-3 rounded-lg bg-[#f3f5f4] px-4 py-2 text-sm">
          Plus <b>{feedCount.live}</b> live Admitad offers ({feedCount.all} in total), refreshed every morning. See and manage them in <b>Coupon dashboard</b>.
        </p>
      )}
      {camps.length > 0 && (
        <table className="mb-4 w-full text-sm">
          <thead className="text-left text-[#5b6865]">
            {bucket ? (
              <tr><th className="py-1">Coupon</th><th>Limits</th><th>Issued</th><th>Taps on Use it</th><th>Validity</th><th /></tr>
            ) : (
              <tr><th className="py-1">Coupon</th><th>Limits</th><th>Issued</th><th>Waiting</th><th>Failed</th><th /></tr>
            )}
          </thead>
          <tbody>
            {camps.map((c) => {
              const st = stats[c.id];
              const p = partners.find((x) => x.id === c.partner_id);
              return (
                <tr key={c.id} className={`border-t border-[#eef1ef] align-top ${c.is_active ? "" : "opacity-60"}`}>
                  <td className="py-2">
                    <span className="flex items-center gap-2">
                      {c.brand_logo_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.brand_logo_url} alt="" className="size-7 rounded border border-[#eef1ef] bg-white object-contain" />
                      )}
                      <span>
                        <span className="block font-semibold">
                          {c.source === "direct" ? `${c.brand_name}: ${c.offer_headline}` : c.title}
                        </span>
                        <span className="block text-xs text-[#5b6865]">
                          {c.source === "direct"
                            ? `Direct from brand · ${c.code_mode === "shared" ? `code ${c.shared_code}` : c.code_mode === "none" ? "no code, link only" : `${st?.codes_left ?? 0} codes left`}`
                            : `Coupons team: ${p?.name ?? "partner"}${p?.mode === "test" ? " (test mode)" : ""}${c.campaign_ref ? ` · ${c.campaign_ref}` : ""}`}
                        </span>
                      </span>
                    </span>
                    {st?.last_error && st.failed > 0 && <span className="block text-xs text-red-700">Last error: {st.last_error}</span>}
                    {moreCodes?.id === c.id && (
                      <span className="mt-2 flex flex-col gap-2">
                        <textarea rows={4} className="font-mono text-xs" placeholder="One code per line" value={moreCodes.text} onChange={(e) => setMoreCodes({ id: c.id, text: e.target.value })} />
                        <span className="flex gap-2">
                          <button className="btn btn-dark !py-1" onClick={addMore}>Add codes</button>
                          <button className="btn btn-line !py-1" onClick={() => setMoreCodes(null)}>Cancel</button>
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="text-xs text-[#3b4745]">
                    {c.per_player_cap ? `${c.per_player_cap} per player` : "No per-player limit"}
                    <br />
                    {c.total_cap ? `${c.total_cap} in total` : "No total limit"}
                  </td>
                  <td className="tabular font-semibold">{st?.issued ?? 0}</td>
                  {bucket ? (
                    <>
                      <td className="tabular">{st?.clicks ?? 0}</td>
                      <td><ValidityBadge v={validity({ is_active: c.is_active, starts_at: c.starts_at ?? null, ends_at: c.ends_at, feed_status: c.feed_status ?? null })} /></td>
                    </>
                  ) : (
                    <>
                      <td className="tabular">{st?.pending ?? 0}</td>
                      <td className={`tabular ${st?.failed ? "font-bold text-red-700" : ""}`}>{st?.failed ?? 0}</td>
                    </>
                  )}
                  <td className="space-y-1 text-right">
                    <button className="btn btn-line !py-1" onClick={() => toggle(c)}>{c.is_active ? "Pause" : "Resume"}</button>
                    {c.code_mode === "unique" && moreCodes?.id !== c.id && (
                      <button className="btn btn-line !py-1" onClick={() => setMoreCodes({ id: c.id, text: "" })}>Add codes</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {camps.length === 0 && !adding && !importing && (
        <p className="mb-2 text-sm text-[#5b6865]">
          {bucket ? "The bucket is empty. Events without their own coupons give points only." : "No coupons for this event yet, so the coupon bucket is used."}
        </p>
      )}
      {importing && <BulkImport onDone={() => { setImporting(false); load(); }} />}

      {adding && (
        <div className="grid gap-5 border-t border-[#eef1ef] pt-4 xl:grid-cols-[1fr_340px]">
          <form onSubmit={add} className="flex flex-col gap-4">
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Where coupons come from">
              {choice("partner", "Coupons team (default)", "A partner like JioCoupons issues each coupon through its API and sends the brand's logo and offer with it.")}
              {choice("direct", "Direct from a brand", "You enter the brand, its logo and offer, and the code or codes the brand gave you. Issued instantly.")}
            </div>

            {f.source === "partner" ? (
              <>
                {partners.filter((p) => p.is_active).length === 0 ? (
                  <p className="rounded-lg bg-[#f3f5f4] px-4 py-3 text-sm">No coupons team set up yet. An admin adds one in Common functions › Coupon partners.</p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label>
                      Coupons team
                      <select value={f.partner_id} onChange={(e) => set({ partner_id: e.target.value })}>
                        <option value="">Choose</option>
                        {partners.filter((p) => p.is_active).map((p) => (
                          <option key={p.id} value={p.id}>{p.name}{p.mode === "test" ? " (test mode)" : ""}</option>
                        ))}
                      </select>
                    </label>
                    <label>Their campaign or offer id (optional)<input maxLength={80} value={f.campaign_ref} onChange={(e) => set({ campaign_ref: e.target.value })} placeholder="Given by the coupons team" /></label>
                  </div>
                )}
                <details className="rounded-lg border border-[#d8dedb] p-3 text-sm">
                  <summary className="cursor-pointer font-semibold">If the team doesn&apos;t send the brand or offer, show this instead (optional)</summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label>Brand name<input maxLength={60} value={f.brand_name} onChange={(e) => set({ brand_name: e.target.value })} /></label>
                    <label>Offer headline<input maxLength={40} value={f.offer_headline} onChange={(e) => set({ offer_headline: e.target.value })} placeholder="20% OFF" /></label>
                    <label className="sm:col-span-2">Offer detail<input maxLength={80} value={f.offer_detail} onChange={(e) => set({ offer_detail: e.target.value })} placeholder="on your first order" /></label>
                    <div className="sm:col-span-2"><ImageUpload kind="logo" label="Brand logo" value={f.brand_logo_url} onChange={(u) => set({ brand_logo_url: u })} /></div>
                  </div>
                </details>
              </>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label>Brand name<span className="text-red-700"> *</span><input maxLength={60} value={f.brand_name} onChange={(e) => set({ brand_name: e.target.value })} placeholder="e.g. Crunch Box" /></label>
                  <label>Offer headline<span className="text-red-700"> *</span><input maxLength={40} value={f.offer_headline} onChange={(e) => set({ offer_headline: e.target.value })} placeholder="20% OFF" /></label>
                  <label className="sm:col-span-2">Offer detail<input maxLength={80} value={f.offer_detail} onChange={(e) => set({ offer_detail: e.target.value })} placeholder="on your first order" /></label>
                </div>
                <ImageUpload kind="logo" label="Brand logo (square works best)" value={f.brand_logo_url} onChange={(u) => set({ brand_logo_url: u })} />
                <label>Terms<textarea rows={2} maxLength={400} value={f.terms} onChange={(e) => set({ terms: e.target.value })} placeholder="Min order ₹299. One use per account. Valid till 31 Dec." /></label>
                <label>Where to use it (https link, optional)<input type="url" value={f.redeem_url} onChange={(e) => set({ redeem_url: e.target.value })} placeholder="https://brand.com/offer" /></label>
                <fieldset className="flex flex-col gap-2 rounded-lg border border-[#d8dedb] p-3">
                  <legend className="px-1 text-sm font-bold">Codes</legend>
                  <label className="!flex items-center gap-2 !font-normal">
                    <input type="radio" className="!mt-0 !w-auto" checked={f.code_mode === "shared"} onChange={() => set({ code_mode: "shared" })} />
                    One code for everyone
                  </label>
                  {f.code_mode === "shared" && <input maxLength={40} value={f.shared_code} onChange={(e) => set({ shared_code: e.target.value.toUpperCase() })} placeholder="CRUNCH20" className="font-mono" />}
                  <label className="!flex items-center gap-2 !font-normal">
                    <input type="radio" className="!mt-0 !w-auto" checked={f.code_mode === "unique"} onChange={() => set({ code_mode: "unique" })} />
                    A different code for each player (paste the brand&apos;s list)
                  </label>
                  {f.code_mode === "unique" && (
                    <>
                      <textarea rows={5} className="font-mono text-xs" value={f.codes} onChange={(e) => set({ codes: e.target.value })} placeholder={"CB-7Q2K9\nCB-X81MD\nCB-4HT2P"} />
                      <span className="text-xs text-[#5b6865]">{codeList.length} codes. When they run out, coupons from this brand stop (or the next brand takes over).</span>
                    </>
                  )}
                </fieldset>
              </>
            )}

            <label className="sm:w-1/2">Last day to hand it out (optional)<input type="date" value={f.ends_at} onChange={(e) => set({ ends_at: e.target.value })} /></label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label>Campaign name (staff only)<input maxLength={80} value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="Optional" /></label>
              <label>Max per player<input type="number" min={1} max={100} value={f.per_player_cap} onChange={(e) => set({ per_player_cap: e.target.value })} placeholder="No limit" /></label>
              <label>Max in total<input type="number" min={1} max={1000000} value={f.total_cap} onChange={(e) => set({ total_cap: e.target.value })} placeholder="No limit" /></label>
            </div>
            <div className="flex items-center gap-2">
              <button className="btn btn-dark">{bucket ? "Add to bucket" : "Switch on coupons"}</button>
              <button type="button" className="btn btn-line" onClick={() => { setAdding(false); setF(EMPTY_FORM); }}>Cancel</button>
              {s.node}
            </div>
          </form>

          <div>
            <p className="mb-2 text-sm font-semibold text-[#3b4745]">What players see</p>
            <div className="brand-canvas rounded-2xl p-4">
              <CouponCard c={preview} />
            </div>
            <p className="mt-2 text-xs text-[#5b6865]">
              {f.source === "partner" ? "With a coupons team, the brand, logo, offer and code come from their reply for each coupon." : "Shown exactly like this to every player who wins it."}
            </p>
          </div>
        </div>
      )}
      {!adding && s.node}
    </Panel>
  );
}

/* ---------------------------------------------------------- bulk import */
const CSV_HEADERS = ["brand", "offer", "detail", "code", "link", "terms", "ends", "logo"] as const;
const CSV_TEMPLATE =
  "brand,offer,detail,code,link,terms,ends,logo\n" +
  'Crunch Box,20% OFF,on your first order,CRUNCH20,https://example.com/offer,"Min order Rs 299",2026-12-31,\n';

/** Split CSV text into rows, handling quoted fields with commas and quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

type ImportRow = { line: number; brand: string; offer: string; detail: string; code: string; link: string; terms: string; ends: string; logo: string; error?: string };

function checkRows(text: string): ImportRow[] {
  const all = parseCsv(text.trim());
  if (all.length === 0) return [];
  const head = all[0].map((h) => h.trim().toLowerCase());
  const hasHeader = head.includes("brand") && head.includes("offer");
  const idx = (k: string, fallback: number) => (hasHeader ? head.indexOf(k) : fallback);
  const pos = Object.fromEntries(CSV_HEADERS.map((k, i) => [k, idx(k, i)])) as Record<(typeof CSV_HEADERS)[number], number>;
  return all.slice(hasHeader ? 1 : 0).map((r, i) => {
    const get = (k: (typeof CSV_HEADERS)[number]) => (pos[k] >= 0 ? (r[pos[k]] ?? "").trim() : "");
    const row: ImportRow = { line: i + (hasHeader ? 2 : 1), brand: get("brand"), offer: get("offer"), detail: get("detail"), code: get("code").toUpperCase(), link: get("link"), terms: get("terms"), ends: get("ends"), logo: get("logo") };
    const errs: string[] = [];
    if (row.brand.length < 2 || row.brand.length > 60) errs.push("brand 2 to 60 letters");
    if (row.offer.length < 2 || row.offer.length > 40) errs.push("offer 2 to 40 letters");
    if (row.detail.length > 80) errs.push("detail over 80 letters");
    if (row.code.length < 3 || row.code.length > 40) errs.push("code 3 to 40 letters");
    if (row.link && !/^https:\/\/[^\s"'<>]+$/.test(row.link)) errs.push("link must start with https://");
    if (row.logo && !/^https:\/\/[^\s"'()<>]+$/.test(row.logo)) errs.push("logo must be an https link");
    if (row.ends && !/^\d{4}-\d{2}-\d{2}$/.test(row.ends)) errs.push("ends as YYYY-MM-DD");
    if (row.ends && /^\d{4}-\d{2}-\d{2}$/.test(row.ends) && new Date(`${row.ends}T23:59:59+05:30`) < new Date()) errs.push("already ended");
    if (row.terms.length > 400) errs.push("terms over 400 letters");
    if (errs.length) row.error = errs.join(", ");
    return row;
  });
}

function BulkImport({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const s = useStatus();
  const rows = text.trim() ? checkRows(text) : [];
  const good = rows.filter((r) => !r.error);
  const bad = rows.filter((r) => r.error);

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return s.fail("That file is over 2 MB. Split it into smaller files.");
    const t = await file.text();
    if (isAdmitadExport(t)) return s.fail("This is an Admitad export. Upload it in Coupon dashboard › Admitad feed, where every offer is checked for validity.");
    setText(t);
  }

  async function save() {
    if (good.length === 0) return s.fail("Nothing to import yet.");
    setBusy(true);
    const { error } = await supabase()
      .from("coupon_campaigns")
      .insert(
        good.map((r) => ({
          match_id: null,
          source: "direct",
          title: `${r.brand} ${r.offer}`.slice(0, 80),
          brand_name: r.brand,
          brand_logo_url: r.logo || null,
          offer_headline: r.offer,
          offer_detail: r.detail || null,
          terms: r.terms || null,
          redeem_url: r.link || null,
          code_mode: "shared",
          shared_code: r.code,
          ends_at: r.ends ? new Date(`${r.ends}T23:59:59+05:30`).toISOString() : null,
        })),
      );
    setBusy(false);
    if (error) return s.fail(error);
    s.ok(`${good.length} coupons added to the bucket.`);
    setText("");
    setTimeout(onDone, 800);
  }

  return (
    <div className="mb-4 flex flex-col gap-3 border-t border-[#eef1ef] pt-4">
      <p className="text-sm text-[#3b4745]">
        Paste rows or upload a CSV file with these columns: <span className="font-mono text-xs">brand, offer, detail, code, link, terms, ends, logo</span>.
        Only brand, offer and code are required. Use your affiliate (for example Cuelinks) tracking link as the link, and the last day as YYYY-MM-DD.{" "}
        <a className="font-semibold underline" download="coupon-bucket-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`}>
          Download template
        </a>
      </p>
      <input type="file" accept=".csv,text/csv" onChange={(e) => readFile(e.target.files?.[0])} />
      <textarea rows={6} className="font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={CSV_TEMPLATE} />
      {rows.length > 0 && (
        <p className="text-sm">
          <span className="font-semibold text-emerald-700">{good.length} ready</span>
          {bad.length > 0 && <span className="font-semibold text-red-700"> · {bad.length} with problems (not imported)</span>}
        </p>
      )}
      {bad.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-lg bg-red-50 p-3 text-xs text-red-800">
          {bad.slice(0, 50).map((r) => <li key={r.line}>Row {r.line}{r.brand ? ` (${r.brand})` : ""}: {r.error}</li>)}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <button className="btn btn-dark" disabled={busy || good.length === 0} onClick={save}>{busy ? "Importing…" : `Import ${good.length || ""} coupons`}</button>
        <button className="btn btn-line" onClick={onDone}>Cancel</button>
        {s.node}
      </div>
    </div>
  );
}
