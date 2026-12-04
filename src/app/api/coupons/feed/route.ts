import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkAdmitadCsv, type FeedReport } from "@/lib/couponFeed";

export const maxDuration = 60;

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 5000;

type Db = ReturnType<typeof supabaseAdmin>;

async function save(db: Db, report: FeedReport, trigger: "cron" | "manual" | "upload", full: boolean) {
  const rows = report.good.slice(0, MAX_ROWS);
  const { data, error } = await db.rpc("feed_sync", {
    p_source: "admitad",
    p_trigger: trigger,
    p_rows: rows,
    p_full: full,
    p_total: report.total,
    p_skipped: report.skipped.length,
    p_reasons: report.reasons,
  });
  if (error) throw new Error(error.message);
  return data as { added: number; updated: number; removed: number; skipped: number };
}

async function logError(db: Db, trigger: "cron" | "manual" | "upload", message: string) {
  await db.from("coupon_feed_runs").insert({ source: "admitad", trigger, error: message.slice(0, 300) });
}

/** Read the Admitad export link saved in Vercel. The link itself never leaves the server. */
async function fetchFeed(): Promise<string> {
  const url = process.env.ADMITAD_COUPON_FEED_URL;
  if (!url) throw new Error("The Admitad export link is not saved yet (ADMITAD_COUPON_FEED_URL in Vercel).");
  if (!/^https:\/\//.test(url)) throw new Error("The Admitad export link must start with https://");
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(40000) });
  if (!res.ok) throw new Error(`Admitad replied ${res.status}. The export link may have expired: generate a new one.`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("The feed is over 8 MB. Narrow the filters in Admitad (India, your programs).");
  return text;
}

async function isStaff(db: Db, request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data } = await db.auth.getUser(token);
  if (!data.user) return false;
  const { data: staff } = await db.from("staff").select("role").eq("user_id", data.user.id).maybeSingle();
  return staff?.role === "admin" || staff?.role === "game_master";
}

const summary = (r: FeedReport) => ({
  total: r.total,
  good: r.good.length,
  skipped: r.skipped.length,
  reasons: r.reasons,
  format: r.format,
  examples: r.skipped.slice(0, 25),
});

/** Vercel Cron, once a day: refresh the bucket from the Admitad export link. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });
  const db = supabaseAdmin();
  if (!process.env.ADMITAD_COUPON_FEED_URL) return Response.json({ skipped: "No Admitad export link saved" });
  try {
    const report = checkAdmitadCsv(await fetchFeed());
    if (report.format !== "admitad") throw new Error("The link did not return an Admitad coupons CSV. Pick CSV when generating the link.");
    return Response.json({ ...summary(report), ...(await save(db, report, "cron", true)) });
  } catch (e) {
    await logError(db, "cron", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

/**
 * Staff, from the CMS:
 *  { mode: "sync" }               fetch the export link now
 *  { mode: "check", csv }         check an uploaded export, save nothing
 *  { mode: "upload", csv }        check and add an uploaded export
 */
export async function POST(request: Request) {
  const db = supabaseAdmin();
  if (!(await isStaff(db, request))) return Response.json({ error: "Sign in again." }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { mode?: string; csv?: string };
  try {
    if (body.mode === "sync") {
      const report = checkAdmitadCsv(await fetchFeed());
      if (report.format !== "admitad") throw new Error("The link did not return an Admitad coupons CSV. Pick CSV when generating the link.");
      return Response.json({ ...summary(report), ...(await save(db, report, "manual", true)) });
    }
    if (body.mode === "check" || body.mode === "upload") {
      const csv = typeof body.csv === "string" ? body.csv : "";
      if (!csv.trim()) return Response.json({ error: "The file is empty." }, { status: 400 });
      if (csv.length > MAX_BYTES) return Response.json({ error: "That file is over 8 MB." }, { status: 400 });
      const report = checkAdmitadCsv(csv);
      if (report.format !== "admitad") return Response.json({ error: "This is not an Admitad coupons export." }, { status: 400 });
      if (body.mode === "check" || report.good.length === 0) return Response.json(summary(report));
      return Response.json({ ...summary(report), ...(await save(db, report, "upload", false)) });
    }
    return Response.json({ error: "Unknown request." }, { status: 400 });
  } catch (e) {
    if (body.mode === "sync") await logError(db, "manual", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
