"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

export type MyCoupon = {
  id: string;
  status: "pending" | "issued" | "failed";
  code: string | null;
  link: string | null;
  title: string;
  description: string | null;
  expires_at: string | null;
  created_at: string;
  issued_at: string | null;
  question_id: string;
  match_title: string;
  partner_name: string;
  partner_logo: string | null;
  campaign_title: string;
};

/** Ask the server to fetch this player's waiting coupons from the partner now. */
async function nudge() {
  const { data } = await supabase().auth.getSession();
  if (!data.session) return;
  await fetch("/api/coupons/dispatch", { method: "POST", headers: { Authorization: `Bearer ${data.session.access_token}` } }).catch(() => undefined);
}

/**
 * The player's coupons (for one match, or all). While any is still on its way
 * from the partner, it nudges the server and checks again every few seconds.
 */
export function useMyCoupons(matchId?: string, refreshKey?: unknown) {
  const [coupons, setCoupons] = useState<MyCoupon[] | null>(null);
  const tries = useRef(0);
  const load = useCallback(async () => {
    const { data } = await supabase().rpc("my_coupons", { p_match: matchId ?? null });
    setCoupons((data as MyCoupon[]) ?? []);
  }, [matchId]);

  useEffect(() => {
    tries.current = 0;
    load();
  }, [load, refreshKey]);

  const waiting = coupons?.some((c) => c.status === "pending") ?? false;
  useEffect(() => {
    if (!waiting || tries.current > 30) return;
    const t = setTimeout(async () => {
      tries.current++;
      await nudge();
      await load();
    }, tries.current === 0 ? 800 : 3000);
    return () => clearTimeout(t);
  }, [waiting, coupons, load]);

  return { coupons, reload: load };
}

export function CouponCard({ c, compact }: { c: MyCoupon; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [now] = useState(() => Date.now());
  const expired = c.expires_at ? new Date(c.expires_at).getTime() < now : false;
  return (
    <div className={`rounded-2xl border-2 border-dashed border-brand/60 bg-black/25 ${compact ? "p-3" : "p-4"} ${expired ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-3">
        {c.partner_logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.partner_logo} alt="" className="size-10 shrink-0 rounded-lg bg-white object-contain p-1" />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand font-display text-lg font-bold text-on-brand" aria-hidden>
            %
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink/65">{c.partner_name}</p>
          <p className="truncate font-display text-xl font-bold leading-tight">{c.title}</p>
        </div>
      </div>

      {c.status === "pending" ? (
        <p className="mt-3 flex items-center gap-2 text-[15px] text-ink/75" role="status">
          <span className="size-2 animate-pulse rounded-full bg-brand" aria-hidden /> Getting your coupon from {c.partner_name}…
        </p>
      ) : c.status === "failed" ? (
        <p className="mt-3 text-[15px] text-ink/75">This coupon couldn&apos;t be issued yet. We&apos;ll keep trying.</p>
      ) : (
        <>
          {c.code && (
            <button
              className="mt-3 flex w-full items-center justify-between rounded-xl bg-black/30 px-4 py-3"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(c.code!);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch {
                  /* copy blocked: the code is on screen anyway */
                }
              }}
              aria-label={`Copy coupon code ${c.code}`}
            >
              <span className="tabular font-display text-2xl font-bold tracking-wider text-brand">{c.code}</span>
              <span className="text-sm font-semibold">{copied ? "Copied" : "Copy"}</span>
            </button>
          )}
          {!compact && c.description && <p className="mt-2 text-sm text-ink/70">{c.description}</p>}
          <div className="mt-3 flex items-center justify-between gap-3 text-sm">
            <span className="text-ink/60">
              {expired ? "Expired" : c.expires_at ? `Valid till ${new Date(c.expires_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}
            </span>
            {c.link && !expired && (
              <a href={c.link} target="_blank" rel="noopener sponsored" className="rounded-xl bg-brand px-4 py-2 font-semibold text-on-brand">
                Use it
              </a>
            )}
          </div>
        </>
      )}
    </div>
  );
}
