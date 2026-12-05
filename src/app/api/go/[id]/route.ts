import { supabaseAdmin } from "@/lib/supabase-admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Use it" on a coupon comes through here: count the tap, then send the
 * player on to the brand's (or affiliate's) link stored on that coupon.
 * Only the coupon id is recorded, never who tapped. Redirects only to the
 * https link already saved on the coupon, so this can't be used to send
 * people anywhere else.
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const fallback = new URL("/rewards", request.url);
  if (!UUID.test(id)) return Response.redirect(fallback, 302);

  const db = supabaseAdmin();
  const { data } = await db
    .from("coupon_issues")
    .select("id, user_id, link, status, coupon_campaigns(redeem_url)")
    .eq("id", id)
    .maybeSingle();
  const camp = (data?.coupon_campaigns ?? null) as { redeem_url: string | null } | { redeem_url: string | null }[] | null;
  const campUrl = Array.isArray(camp) ? camp[0]?.redeem_url : camp?.redeem_url;
  const link = data?.status === "issued" ? data.link ?? campUrl ?? null : null;

  let target: URL | null = null;
  try {
    target = link ? new URL(link) : null;
  } catch {
    target = null;
  }
  if (!target || target.protocol !== "https:") return Response.redirect(fallback, 302);

  // Winnings unlock only after the player's mobile number is verified.
  const { data: owner } = await db.auth.admin.getUserById(data!.user_id as string);
  if (!owner.user?.phone || !owner.user.phone_confirmed_at) {
    return Response.redirect(new URL("/rewards?unlock=1", request.url), 302);
  }

  await db.from("coupon_clicks").insert({ issue_id: id });
  return new Response(null, { status: 302, headers: { Location: target.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
