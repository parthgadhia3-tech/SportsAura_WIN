"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Visit = {
  visit_id: string;
  venue: string;
  ref: string | null;
  mobile: boolean | null;
  first_at: string;
  last_at: string;
  seconds: number;
  steps: string[] | null;
  furthest: string | null;
};

const VENUES = ["irish-house", "tap-andheri", "social-goregaon", "default"];
const STEP_LABEL: Record<string, string> = {
  open: "Opened the link",
  start: "Started the demo",
  joined: "Joined the game",
  q1: "Answered question 1",
  q2: "Answered question 2",
  q3: "Answered all 3 questions",
  board: "Saw the leaderboard",
  champion: "Saw the champion card",
  venue: "Saw what the venue gets",
  brand_spaces: "Saw the brand spaces",
};
const FUNNEL = ["open", "start", "q3", "venue", "brand_spaces"] as const;
const SITE = "https://sportsaura-win.vercel.app";

const when = (s: string) => new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const dur = (s: number) => (s < 60 ? `${Math.max(s, 0)}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
const nameOf = (v: string) => (v === "default" ? "Generic demo" : v.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()));

/** CMS: who opened the venue demos, how far they got, and how long they stayed. */
export function DemoViewsPanel() {
  const [days, setDays] = useState(30);
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [venue, setVenue] = useState("irish-house");
  const [ref, setRef] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase().rpc("demo_visits", { p_days: days });
    setVisits((data as Visit[]) ?? []);
  }, [days]);
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const cleanRef = ref.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const link = `${SITE}/demo?v=${venue}${cleanRef ? `&r=${cleanRef}` : ""}`;

  // Group by venue + recipient label.
  const groups = new Map<string, Visit[]>();
  for (const v of visits ?? []) {
    const k = `${v.venue}|${v.ref ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), v]);
  }
  const rows = [...groups.entries()].map(([k, vs]) => {
    const [vn, rf] = k.split("|");
    const reached = (s: string) => vs.filter((v) => (v.steps ?? []).includes(s)).length;
    return {
      key: k,
      venue: vn,
      ref: rf,
      visits: vs.length,
      last: vs[0].first_at,
      longest: Math.max(...vs.map((v) => v.seconds)),
      funnel: FUNNEL.map((s) => reached(s)),
    };
  });

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <h2 className="text-lg font-bold">Demo views</h2>
        <p className="mt-1 text-sm text-[#5b6865]">
          See who opened a venue demo, how far they got and how long they stayed. Anonymous: no names, phone numbers or IP addresses are stored.
          Updates every 30 seconds.
        </p>

        <div className="mt-4 rounded-lg bg-[#f3f5f4] p-4">
          <p className="text-sm font-semibold">Make a link for one person</p>
          <p className="mt-0.5 text-xs text-[#5b6865]">Give each person their own label, so you know exactly who opened it. Add &amp;t=0 to a link to test it without being counted.</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="text-xs font-semibold">
              Venue
              <select className="mt-1 !w-48" value={venue} onChange={(e) => setVenue(e.target.value)}>
                {VENUES.filter((v) => v !== "default").map((v) => <option key={v} value={v}>{nameOf(v)}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold">
              Who it&apos;s for (label)
              <input className="mt-1 !w-56" placeholder="e.g. irish-house-manager" maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} />
            </label>
            <button
              className="btn btn-dark !py-2"
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
          <p className="mt-2 break-all font-mono text-xs">{link}</p>
        </div>
      </section>

      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">By link</h2>
          <select className="!w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-left text-[#5b6865]">
              <tr>
                <th className="py-1">Venue demo</th><th>Label</th><th>Visits</th><th>Last opened</th><th>Longest stay</th>
                <th>Started</th><th>Played all 3</th><th>Venue page</th><th>Brand spaces</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-[#eef1ef]">
                  <td className="py-2 font-semibold">{nameOf(r.venue)}</td>
                  <td className="text-xs">{r.ref || <span className="text-[#5b6865]">no label</span>}</td>
                  <td className="tabular font-semibold">{r.visits}</td>
                  <td className="text-xs">{when(r.last)}</td>
                  <td className="tabular">{dur(r.longest)}</td>
                  {r.funnel.slice(1).map((n, i) => (
                    <td key={i} className={`tabular ${n > 0 ? "font-semibold text-emerald-700" : "text-[#5b6865]"}`}>{n > 0 ? `✓ ${n}` : "–"}</td>
                  ))}
                </tr>
              ))}
              {visits && rows.length === 0 && (
                <tr><td colSpan={9} className="py-3 text-[#5b6865]">No one has opened a demo link in this period yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-[#d8dedb] bg-white p-5">
        <h2 className="text-lg font-bold">Every visit</h2>
        <div className="mt-3 max-h-[480px] overflow-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead className="sticky top-0 bg-white text-left text-[#5b6865]">
              <tr><th className="py-1">When</th><th>Venue demo</th><th>Label</th><th>Device</th><th>Time spent</th><th>Got as far as</th></tr>
            </thead>
            <tbody>
              {(visits ?? []).map((v) => (
                <tr key={v.visit_id} className="border-t border-[#eef1ef]">
                  <td className="py-2 text-xs">{when(v.first_at)}</td>
                  <td>{nameOf(v.venue)}</td>
                  <td className="text-xs">{v.ref ?? "–"}</td>
                  <td className="text-xs">{v.mobile ? "Phone" : "Computer"}</td>
                  <td className="tabular">{dur(v.seconds)}</td>
                  <td>{STEP_LABEL[v.furthest ?? "open"] ?? v.furthest}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-[#5b6865]">
          Time spent counts while the page is open on screen, in 30-second steps. Each time the link is opened in a new tab counts as one visit, so one person can
          show up as several visits.
        </p>
      </section>
    </div>
  );
}
