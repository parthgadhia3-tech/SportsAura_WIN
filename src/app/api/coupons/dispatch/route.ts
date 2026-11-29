import { supabaseAdmin } from "@/lib/supabase-admin";
import { dispatchCoupons } from "@/lib/coupons";

export const maxDuration = 60;

/**
 * Sends queued coupons to the partner APIs.
 * - Staff (after settling a question): everyone's due coupons.
 * - A player whose coupon is on its way: only their own.
 * - Vercel Cron (GET, with CRON_SECRET): a daily sweep for anything left over.
 */
export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });
  const db = supabaseAdmin();
  const { data } = await db.auth.getUser(token);
  if (!data.user) return Response.json({ error: "Sign in again." }, { status: 401 });
  const { data: staff } = await db.from("staff").select("role").eq("user_id", data.user.id).maybeSingle();
  const isStaff = staff?.role === "admin" || staff?.role === "game_master";
  try {
    const result = await dispatchCoupons(db, isStaff ? { limit: 100 } : { limit: 10, userId: data.user.id });
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });
  const db = supabaseAdmin();
  let total = { sent: 0, issued: 0, failed: 0 };
  // A few rounds, so a backlog clears in one sweep.
  for (let i = 0; i < 5; i++) {
    const r = await dispatchCoupons(db, { limit: 100 });
    total = { sent: total.sent + r.sent, issued: total.issued + r.issued, failed: total.failed + r.failed };
    if (r.sent < 100) break;
  }
  return Response.json(total);
}
