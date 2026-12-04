"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/copy";
import { PAYOUT_MODELS, type PayoutModel } from "@/lib/couponFeed";

/* ---------------------------------------------------------------- types */
type Camp = {
  id: string;
  match_id: string | null;
  source: "partner" | "direct";
  title: string;
  brand_name: string | null;
  brand_logo_url: string | null;
  offer_headline: string | null;
  code_mode: "shared" | "unique" | "none" | null;
  shared_code: string | null;
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  program_key: string | null;
  ext_source: string | null;
  feed_status: "valid" | "removed" | "invalid" | null;
  feed_note: string | null;
  created_at: string;
};
type Program = { key: string; source: string; name: string; payout_model: PayoutModel; payout_rate: string | null; notes: string | null; is_paused: boolean };
type Dash = { campaign_id: string; issued_total: number; issued_window: number; clicks_total: number; clicks_window: number; players_window: number; last_issued_at: string | null };
type Day = { day: string; issued: number; clicks: number };
type Run = { id: number; trigger: string; ran_at: string; rows_total: number; added: number; updated: number; removed: number; skipped: number; reasons: Record<string, number>; error: string | null };
type CheckResult = {
  total: number;
  good: number;
  skipped: number;
  reasons: Record<string, number>;
  examples: { line: number; brand: string; name: string; reason: string }[];
  added?: number;
  updated?: number;
  removed?: number;
  error?: string;
};

export type Validity = { key: "live" | "soon" | "ending" | "expired" | "removed" | "paused" | "brand_paused" | "starts"; label: string; tone: "ok" | "warn" | "bad" | "mute" };

const DAY = 86400000;
const fmtDate = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** Can this coupon be handed out right now, and if not, why. Same rules as the database. */
export function validity(c: Pick<Camp, "is_active" | "starts_at" | "ends_at" | "feed_status">, brandPaused = false, now = Date.now()): Validity {
  if (c.feed_status === "removed") return { key: "removed", label: "Removed from feed", tone: "bad" };
  if (c.feed_status === "invalid") return { key: "removed", label: "Failed checks", tone: "bad" };
  if (c.ends_at && new Date(c.ends_at).getTime() <= now) return { key: "expired", label: `Expired ${fmtDate(c.ends_at)}`, tone: "bad" };
  if (!c.is_active) return { key: "paused", label: "Paused", tone: "mute" };
  if (brandPaused) return { key: "brand_paused", label: "Brand paused", tone: "mute" };
  if (c.starts_at && new Date(c.starts_at).getTime() > now) return { key: "starts", label: `Starts ${fmtDate(c.starts_at)}`, tone: "mute" };
  if (c.ends_at) {
    const days = Math.ceil((new Date(c.ends_at).getTime() - now) / DAY);
    if (days <= 7) return { key: "ending", label: days <= 1 ? "Ends today" : `Ends in ${days} days`, tone: "warn" };
    return { key: "live", label: `Valid till ${fmtDate(c.ends_at)}`, tone: "ok" };
  }
  return { key: "live", label: "Valid, no end date", tone: "ok" };
}

export function ValidityBadge({ v }: { v: Validity }) {
  const cls = {
    ok: "bg-emerald-100 text-emerald-900",
    warn: "bg-amber-100 text-amber-900",
    bad: "bg-red-100 text-red-800",
    mute: "bg-[#eef1ef] text-[#3b4745]",
  }[v.tone];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${cls}`}>{v.label}</span>;
}

async function staffPost(body: unknown): Promise<CheckResult> {
  const { data } = await supabase().auth.getSession();
  const res = await fetch("/api/coupons/feed", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as CheckResult;
  if (!res.ok) return { ...json, error: json.error ?? `Failed (${res.status})` };
  return json;
}

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "–");

/* ================================================================ dashboard */
export function CouponDashboardPanel() {
  const [days, setDays] = useState(30);
  const [camps, setCamps] = useState<Camp[]>([]);
  const [programs, setPrograms] = useState<Program[]>([]);
  const [dash, setDash] = useState<Record<string, Dash>>({});
  const [daily, setDaily] = useState<Day[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [filter, setFilter] = useState<"all" | "live" | "ending" | "problem">("all");
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const sb = supabase();
    const [c, p, d, dl, r] = await Promise.all([
      sb.from("coupon_campaigns").select("id, match_id, source, title, brand_name, brand_logo_url, offer_headline, code_mode, shared_code, is_active, starts_at, ends_at, program_key, ext_source, feed_status, feed_note, created_at").order("created_at", { ascending: false }).limit(5000),
      sb.from("coupon_programs").select("*").order("name"),
      sb.rpc("coupon_dashboard", { p_days: days }),
      sb.rpc("coupon_daily", { p_days: days }),
      sb.from("coupon_feed_runs").select("*").order("ran_at", { ascending: false }).limit(5),
    ]);
    setCamps((c.data as Camp[]) ?? []);
    setPrograms((p.data as Program[]) ?? []);
    setDash(Object.fromEntries(((d.data as Dash[]) ?? []).map((x) => [x.campaign_id, x])));
    setDaily((dl.data as Day[]) ?? []);
    setRuns((r.data as Run[]) ?? []);
    setNow(Date.now());
  }, [days]);
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const say = (text: string, bad = false) => {
    setMsg({ text, bad });
    if (!bad) setTimeout(() => setMsg(null), 4000);
  };

  const progMap: Record<string, Program> = Object.fromEntries(programs.map((p) => [p.key, p]));
  const rows = camps.map((c) => ({ c, v: validity(c, !!(c.program_key && progMap[c.program_key]?.is_paused), now), d: dash[c.id] }));

  const totals = rows.reduce(
    (t, r) => ({
      issued: t.issued + (r.d?.issued_window ?? 0),
      clicks: t.clicks + (r.d?.clicks_window ?? 0),
      players: t.players + (r.d?.players_window ?? 0),
    }),
    { issued: 0, clicks: 0, players: 0 },
  );
  const count = (k: Validity["key"][]) => rows.filter((r) => k.includes(r.v.key)).length;
  const live = count(["live", "ending"]);

  // Brands (programs), plus direct brands grouped by name.
  const brands = (() => {
    const m = new Map<string, { key: string; name: string; program: Program | null; offers: number; live: number; issued: number; clicks: number; logo: string | null }>();
    for (const r of rows) {
      const key = r.c.program_key ?? `direct:${(r.c.brand_name ?? r.c.title).toLowerCase()}`;
      const prog = r.c.program_key ? progMap[r.c.program_key] ?? null : null;
      const b = m.get(key) ?? { key, name: prog ? r.c.brand_name ?? prog.name : r.c.brand_name ?? r.c.title, program: prog, offers: 0, live: 0, issued: 0, clicks: 0, logo: r.c.brand_logo_url };
      b.offers++;
      if (r.v.key === "live" || r.v.key === "ending") b.live++;
      b.issued += r.d?.issued_window ?? 0;
      b.clicks += r.d?.clicks_window ?? 0;
      b.logo = b.logo ?? r.c.brand_logo_url;
      m.set(key, b);
    }
    return [...m.values()].sort((a, b) => b.issued - a.issued || b.live - a.live || a.name.localeCompare(b.name));
  })();

  async function updateProgram(key: string, patch: Partial<Program>) {
    const { error } = await supabase().from("coupon_programs").update({ ...patch, updated_at: new Date().toISOString() }).eq("key", key);
    if (error) return say(friendlyError(error), true);
    setPrograms((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  }

  async function toggleCamp(c: Camp) {
    const { error } = await supabase().from("coupon_campaigns").update({ is_active: !c.is_active }).eq("id", c.id);
    if (error) return say(friendlyError(error), true);
    load();
  }

  const shown = rows.filter((r) =>
    filter === "all" ? true : filter === "live" ? r.v.key === "live" || r.v.key === "ending" : filter === "ending" ? r.v.key === "ending" : ["expired", "removed"].includes(r.v.key),
  );

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">Coupon dashboard</h2>
            <p className="mt-1 text-sm text-[#5b6865]">Every right answer wins a coupon. This shows how many went out, how many players tapped Use it, and which offers are still valid. Counts only, never who.</p>
          </div>
          <label className="!flex items-center gap-2 text-sm">
            Period
            <select className="!w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={1}>Today</option>
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
          </label>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="Coupons handed out" value={totals.issued.toLocaleString("en-IN")} />
          <Tile label="Taps on Use it" value={totals.clicks.toLocaleString("en-IN")} sub={`Tap rate ${pct(totals.clicks, totals.issued)}`} />
          <Tile label="Live offers" value={String(live)} sub={`${count(["ending"])} ending within 7 days`} warn={count(["ending"]) > 0} />
          <Tile label="Expired or removed" value={String(count(["expired", "removed"]))} sub="Not handed out any more" />
        </div>

        <DailyChart days={daily} />
      </section>

      <FeedPanel runs={runs} onChanged={load} say={say} />
      {msg && (
        <p className={`rounded-lg px-4 py-2 text-sm font-medium ${msg.bad ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-900"}`} role="status">{msg.text}</p>
      )}

      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <h2 className="text-lg font-bold">Deals by brand: how we earn</h2>
        <p className="mb-3 mt-1 text-sm text-[#5b6865]">
          Set how each brand pays you. Admitad brands are filled from the program name when it says, e.g. &quot;[CPS]&quot;; check the rate on the program page in Admitad and type it here. Pausing a brand stops all its coupons.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-left text-[#5b6865]">
              <tr><th className="py-1">Brand</th><th>Source</th><th>How we earn</th><th>Rate</th><th>Live / all offers</th><th>Handed out</th><th>Taps</th><th>Tap rate</th><th /></tr>
            </thead>
            <tbody>
              {brands.map((b) => (
                <tr key={b.key} className={`border-t border-[#eef1ef] ${b.program?.is_paused ? "opacity-60" : ""}`}>
                  <td className="py-2">
                    <span className="flex items-center gap-2">
                      {b.logo && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={b.logo} alt="" className="size-6 rounded border border-[#eef1ef] bg-white object-contain" />
                      )}
                      <span className="font-semibold">{b.name}</span>
                    </span>
                  </td>
                  <td className="text-xs">{b.program ? (b.program.source === "admitad" ? "Admitad" : b.program.source) : "Direct"}</td>
                  <td>
                    {b.program ? (
                      <select
                        aria-label={`How ${b.name} pays`}
                        className={`!w-auto !py-1 text-xs ${b.program.payout_model === "Unknown" ? "!border-amber-500" : ""}`}
                        value={b.program.payout_model}
                        title={PAYOUT_MODELS.find((m) => m.key === b.program!.payout_model)?.help}
                        onChange={(e) => updateProgram(b.program!.key, { payout_model: e.target.value as PayoutModel })}
                      >
                        {PAYOUT_MODELS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                      </select>
                    ) : (
                      <span className="text-xs text-[#5b6865]">Brand deal</span>
                    )}
                  </td>
                  <td>
                    {b.program && (
                      <input
                        aria-label={`${b.name} rate`}
                        className="!w-32 !py-1 text-xs"
                        maxLength={60}
                        defaultValue={b.program.payout_rate ?? ""}
                        placeholder="e.g. 6% or ₹40"
                        onBlur={(e) => e.target.value !== (b.program!.payout_rate ?? "") && updateProgram(b.program!.key, { payout_rate: e.target.value.trim() || null })}
                      />
                    )}
                  </td>
                  <td className="tabular">{b.live} / {b.offers}</td>
                  <td className="tabular font-semibold">{b.issued.toLocaleString("en-IN")}</td>
                  <td className="tabular">{b.clicks.toLocaleString("en-IN")}</td>
                  <td className="tabular">{pct(b.clicks, b.issued)}</td>
                  <td className="text-right">
                    {b.program && (
                      <button className="btn btn-line !py-1" onClick={() => updateProgram(b.program!.key, { is_paused: !b.program!.is_paused })}>
                        {b.program.is_paused ? "Resume brand" : "Pause brand"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {brands.length === 0 && (
                <tr><td colSpan={9} className="py-3 text-[#5b6865]">No coupons yet. Sync your Admitad link or add offers in Coupon bucket.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">What CPS, CPA, CPL, CPI mean</summary>
          <ul className="mt-2 space-y-1 text-[#3b4745]">
            {PAYOUT_MODELS.filter((m) => m.key !== "Unknown").map((m) => <li key={m.key}><b>{m.label}</b>: {m.help}</li>)}
          </ul>
        </details>
      </section>

      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Every offer and its validity</h2>
          <div className="flex gap-1" role="tablist" aria-label="Filter offers">
            {([
              ["all", `All (${rows.length})`],
              ["live", `Live (${live})`],
              ["ending", `Ending soon (${count(["ending"])})`],
              ["problem", `Expired or removed (${count(["expired", "removed"])})`],
            ] as const).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={filter === k} className={`btn !py-1 text-xs ${filter === k ? "btn-dark" : "btn-line"}`} onClick={() => setFilter(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 max-h-[560px] overflow-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="sticky top-0 bg-white text-left text-[#5b6865]">
              <tr><th className="py-1">Offer</th><th>Code</th><th>Where</th><th>Validity</th><th>Handed out</th><th>Taps</th><th /></tr>
            </thead>
            <tbody>
              {shown.slice(0, 500).map(({ c, v, d }) => (
                <tr key={c.id} className="border-t border-[#eef1ef] align-top">
                  <td className="py-2">
                    <span className="block font-semibold">{c.brand_name ? `${c.brand_name}: ${c.offer_headline}` : c.title}</span>
                    <span className="block text-xs text-[#5b6865]">
                      {c.ext_source === "admitad" ? "Admitad" : c.source === "partner" ? "Coupons team" : "Added by hand"}
                      {c.feed_note && c.feed_status !== "valid" ? ` · ${c.feed_note}` : ""}
                    </span>
                  </td>
                  <td className="font-mono text-xs">{c.code_mode === "shared" ? c.shared_code : c.code_mode === "unique" ? "Unique codes" : c.code_mode === "none" ? "No code, link only" : "From partner"}</td>
                  <td className="text-xs">{c.match_id ? "One event" : "Bucket"}</td>
                  <td><ValidityBadge v={v} /></td>
                  <td className="tabular">{d?.issued_window ?? 0}<span className="text-xs text-[#5b6865]"> / {d?.issued_total ?? 0} all time</span></td>
                  <td className="tabular">{d?.clicks_window ?? 0}</td>
                  <td className="text-right">
                    {(v.key === "live" || v.key === "ending" || v.key === "paused" || v.key === "starts") && (
                      <button className="btn btn-line !py-1" onClick={() => toggleCamp(c)}>{c.is_active ? "Pause" : "Resume"}</button>
                    )}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={7} className="py-3 text-[#5b6865]">Nothing here.</td></tr>}
            </tbody>
          </table>
          {shown.length > 500 && <p className="mt-2 text-xs text-[#5b6865]">Showing the first 500 of {shown.length}.</p>}
        </div>
      </section>
    </div>
  );
}

function Tile({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-[#f3f5f4] p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-[#5b6865]">{label}</p>
      <p className="tabular mt-1 text-3xl font-extrabold">{value}</p>
      {sub && <p className={`mt-0.5 text-xs ${warn ? "font-semibold text-amber-800" : "text-[#5b6865]"}`}>{sub}</p>}
    </div>
  );
}

/** Coupons handed out (dark) and taps (orange) per day. */
function DailyChart({ days }: { days: Day[] }) {
  if (days.length < 2) return null;
  const max = Math.max(1, ...days.map((d) => d.issued));
  const W = 720;
  const H = 140;
  const bw = W / days.length;
  return (
    <figure className="mt-5">
      <figcaption className="mb-2 flex items-center gap-4 text-xs text-[#3b4745]">
        <span className="font-semibold">Per day</span>
        <span className="flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm bg-[#17201f]" /> Handed out</span>
        <span className="flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm bg-[#C2410C]" /> Taps on Use it</span>
        <span className="ml-auto">Highest day: {max.toLocaleString("en-IN")}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="w-full" role="img" aria-label="Coupons handed out and taps per day">
        <line x1={0} x2={W} y1={H} y2={H} stroke="#d8dedb" />
        {days.map((d, i) => {
          const h1 = (d.issued / max) * (H - 8);
          const h2 = (d.clicks / max) * (H - 8);
          const x = i * bw;
          const w = Math.max(2, bw * 0.38);
          return (
            <g key={d.day}>
              <title>{`${fmtDate(d.day)}: ${d.issued} handed out, ${d.clicks} taps`}</title>
              <rect x={x + bw * 0.1} y={H - h1} width={w} height={h1} rx={2} fill="#17201f" />
              <rect x={x + bw * 0.1 + w + 1} y={H - h2} width={w} height={h2} rx={2} fill="#C2410C" />
              {(i === 0 || i === days.length - 1 || (days.length <= 14 && i % 2 === 0) || (days.length > 14 && i % 7 === 0)) && (
                <text x={x + bw / 2} y={H + 13} textAnchor="middle" fontSize="10" fill="#5b6865">{fmtDate(d.day)}</text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/* ---------------------------------------------------------------- feed */
function FeedPanel({ runs, onChanged, say }: { runs: Run[]; onChanged: () => void; say: (t: string, bad?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [csv, setCsv] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const last = runs[0];

  async function syncNow() {
    setBusy(true);
    const r = await staffPost({ mode: "sync" });
    setBusy(false);
    if (r.error) return say(r.error, true);
    say(`Synced: ${r.added ?? 0} new, ${r.updated ?? 0} refreshed, ${r.removed ?? 0} removed, ${r.skipped} skipped.`);
    onChanged();
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return say("That file is over 8 MB. Narrow the filters in Admitad.", true);
    const text = await file.text();
    setCsv(text);
    setBusy(true);
    const r = await staffPost({ mode: "check", csv: text });
    setBusy(false);
    if (r.error) {
      setCsv(null);
      return say(r.error, true);
    }
    setCheck(r);
  }

  async function addUpload() {
    if (!csv) return;
    setBusy(true);
    const r = await staffPost({ mode: "upload", csv });
    setBusy(false);
    if (r.error) return say(r.error, true);
    say(`${r.added ?? 0} new coupons added, ${r.updated ?? 0} refreshed.`);
    setCsv(null);
    setCheck(null);
    onChanged();
  }

  return (
    <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Admitad feed</h2>
          <p className="mt-1 text-sm text-[#5b6865]">
            Refreshes the coupon bucket from your Admitad export link every morning at 5:45 AM. Each offer is checked: expired, no tracking link, no code or not tracked
            are skipped. Offers that leave the feed stop being handed out.
          </p>
        </div>
        <div className="flex gap-2">
          <label className={`btn btn-line !py-1 cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}>
            Upload export
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          <button className="btn btn-dark !py-1" disabled={busy} onClick={syncNow}>{busy ? "Working…" : "Sync now"}</button>
        </div>
      </div>

      <div className="mt-3 rounded-lg bg-[#f3f5f4] p-3 text-sm">
        {last ? (
          last.error ? (
            <p className="text-red-800"><b>Last run failed</b> ({new Date(last.ran_at).toLocaleString("en-IN")}): {last.error}</p>
          ) : (
            <>
              <p>
                <b>Last run</b> {new Date(last.ran_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} ({last.trigger === "cron" ? "automatic" : last.trigger === "upload" ? "uploaded file" : "Sync now"}):{" "}
                {last.rows_total} in the file, {last.added} new, {last.updated} refreshed, {last.removed} removed, {last.skipped} skipped.
              </p>
              {last.skipped > 0 && <Reasons reasons={last.reasons} />}
            </>
          )
        ) : (
          <p className="text-[#5b6865]">Not run yet. Save the export link in Vercel as ADMITAD_COUPON_FEED_URL, then press Sync now. Or upload an export file.</p>
        )}
      </div>

      {check && (
        <div className="mt-3 rounded-lg border border-[#d8dedb] p-3 text-sm">
          <p>
            <b>Check of your file:</b> {check.total} offers. <span className="font-semibold text-emerald-700">{check.good} pass</span>
            {check.skipped > 0 && <span className="font-semibold text-red-700">, {check.skipped} fail and will be skipped</span>}.
          </p>
          {check.total === 0 && <p className="mt-1 text-amber-900">The file has only the header row. In Admitad, join brand programs first (Programs), then export again from Tools › Coupons and promo codes.</p>}
          {check.skipped > 0 && <Reasons reasons={check.reasons} />}
          {check.examples.length > 0 && (
            <ul className="mt-2 max-h-40 overflow-auto text-xs text-[#3b4745]">
              {check.examples.map((x) => <li key={x.line}>Row {x.line}: {x.brand} · {x.name} · <b>{x.reason}</b></li>)}
            </ul>
          )}
          <div className="mt-3 flex gap-2">
            {check.good > 0 && <button className="btn btn-dark !py-1" disabled={busy} onClick={addUpload}>Add {check.good} to the bucket</button>}
            <button className="btn btn-line !py-1" onClick={() => { setCheck(null); setCsv(null); }}>Close</button>
          </div>
        </div>
      )}
    </section>
  );
}

function Reasons({ reasons }: { reasons: Record<string, number> }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-2 text-xs">
      {Object.entries(reasons).map(([k, n]) => (
        <li key={k} className="rounded-full bg-white px-2 py-0.5">{k}: <b>{n}</b></li>
      ))}
    </ul>
  );
}
