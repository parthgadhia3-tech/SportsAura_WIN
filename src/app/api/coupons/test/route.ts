import { staffCaller } from "@/lib/server-auth";
import { callPartner, type Partner } from "@/lib/coupons";

/** Admin: call a partner once with a sample right answer and show exactly what happened. Nothing is saved. */
export async function POST(request: Request) {
  const c = await staffCaller(request);
  if (c instanceof Response) return c;
  if (c.role !== "admin") return Response.json({ error: "Only admins can test partners." }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { partner_id?: string } | null;
  if (!body?.partner_id) return Response.json({ error: "Pick a partner." }, { status: 400 });
  const [{ data: p }, { data: s }] = await Promise.all([
    c.db.from("coupon_partners").select("*").eq("id", body.partner_id).maybeSingle(),
    c.db.from("coupon_partner_secrets").select("api_key, signing_secret").eq("partner_id", body.partner_id).maybeSingle(),
  ]);
  if (!p) return Response.json({ error: "Partner not found." }, { status: 404 });
  const result = await callPartner(p as Partner, s, {
    reference_id: `test-${crypto.randomUUID()}`,
    player_ref: "sa_test_player",
    campaign_ref: "TEST-CAMPAIGN",
    match_id: "00000000-0000-0000-0000-000000000000",
    match_title: "Test event: IND vs WI",
    question_id: "00000000-0000-0000-0000-000000000000",
    question: "Will the next over go for 10+ runs?",
    answered_at: new Date().toISOString(),
    timestamp: String(Math.floor(Date.now() / 1000)),
  });
  return Response.json(result);
}
