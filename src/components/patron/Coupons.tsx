"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { COUPONS_CHANGED, VerifyPhoneSheet } from "./VerifyPhone";

export type MyCoupon = {
  id: string;
  status: "pending" | "issued" | "failed";
  code: string | null;
  link: string | null;
  brand_name: string;
  brand_logo: string | null;
  offer: string;
  offer_detail: string | null;
  terms: string | null;
  expires_at: string | null;
  created_at: string;
  issued_at: string | null;
  question_id: string;
  match_title: string;
  issued_by: string | null;
  /** Code and link stay hidden until the player verifies their mobile number. */
  locked?: boolean;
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

  useEffect(() => {
    const on = () => load();
    window.addEventListener(COUPONS_CHANGED, on);
    return () => window.removeEventListener(COUPONS_CHANGED, on);
  }, [load]);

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

const initials = (name: string) =>
  name
    .replace(/\(.*?\)/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

/**
 * A coupon, drawn as a ticket: the brand's logo and name, the offer in big
 * type (e.g. "20% OFF" / "on your first order"), then the code, terms,
 * expiry and a Use it button. Light paper so any brand logo reads well.
 */
export function CouponCard({ c, compact }: { c: MyCoupon; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [now] = useState(() => Date.now());
  const expired = c.expires_at ? new Date(c.expires_at).getTime() < now : false;
  const notch = { background: "var(--brand-bg, #0C2427)", backgroundAttachment: "fixed" } as const;

  return (
    <article
      className={`relative overflow-hidden rounded-2xl bg-[#FFFDF7] text-[#14201F] shadow-[0_12px_40px_-16px_rgba(0,0,0,.7)] ${expired ? "opacity-60 grayscale" : ""}`}
      aria-label={`${c.brand_name}: ${c.offer}${c.offer_detail ? " " + c.offer_detail : ""}`}
    >
      {/* Brand + offer */}
      <div className={`flex items-center gap-4 ${compact ? "p-3" : "p-4"}`}>
        <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-black/10 bg-white ${compact ? "size-14" : "size-16"}`}>
          {c.brand_logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.brand_logo} alt={`${c.brand_name} logo`} loading="lazy" decoding="async" className="size-full object-contain p-1.5" />
          ) : (
            <span className="font-display text-2xl font-extrabold text-[#14201F]/70" aria-hidden>
              {initials(c.brand_name) || "%"}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold uppercase tracking-wider text-[#14201F]/60">{c.brand_name}</p>
          <p className={`font-display font-extrabold leading-none text-[#C2410C] ${compact ? "text-3xl" : "text-4xl"}`}>{c.offer}</p>
          {c.offer_detail && <p className="mt-0.5 truncate text-[15px] font-semibold text-[#14201F]/80">{c.offer_detail}</p>}
        </div>
      </div>

      {/* Perforation */}
      <div className="relative h-0 border-t-2 border-dashed border-black/15" aria-hidden>
        <span className="absolute -left-3 -top-3 size-6 rounded-full" style={notch} />
        <span className="absolute -right-3 -top-3 size-6 rounded-full" style={notch} />
      </div>

      {/* Code + terms */}
      <div className={compact ? "p-3" : "p-4"}>
        {c.status === "pending" ? (
          <p className="flex items-center gap-2 text-[15px] font-medium text-[#14201F]/75" role="status">
            <span className="size-2 animate-pulse rounded-full bg-[#C2410C]" aria-hidden /> Getting your code…
          </p>
        ) : c.status === "failed" ? (
          <p className="text-[15px] text-[#14201F]/75">This coupon couldn&apos;t be issued yet. We&apos;ll keep trying.</p>
        ) : c.locked ? (
          <>
            <button
              className="flex w-full items-center justify-between gap-3 rounded-xl border-2 border-dashed border-[#C2410C]/50 bg-[#FFF3E8] px-4 py-2.5"
              onClick={() => setUnlocking(true)}
              aria-label="Verify your mobile number to unlock this coupon"
            >
              <span className="min-w-0 text-left">
                <span className="block text-[11px] font-semibold uppercase tracking-widest text-[#14201F]/55">Code</span>
                <span className="block select-none font-display text-2xl font-bold tracking-wider blur-[6px]" aria-hidden>SPORTS20</span>
              </span>
              <span className="shrink-0 rounded-lg bg-[#C2410C] px-3 py-1.5 text-sm font-semibold text-white">🔒 Unlock</span>
            </button>
            <p className="mt-2 text-[13px] leading-snug text-[#14201F]/65">Verify your mobile number once to unlock this and every coupon you win.</p>
            {unlocking && <VerifyPhoneSheet onClose={() => setUnlocking(false)} />}
          </>
        ) : (
          <>
            {c.code && (
              <button
                className="flex w-full items-center justify-between gap-3 rounded-xl border-2 border-dashed border-[#C2410C]/50 bg-[#FFF3E8] px-4 py-2.5"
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
                <span className="min-w-0 text-left">
                  <span className="block text-[11px] font-semibold uppercase tracking-widest text-[#14201F]/55">Code</span>
                  <span className="tabular block truncate font-display text-2xl font-bold tracking-wider">{c.code}</span>
                </span>
                <span className="shrink-0 rounded-lg bg-[#14201F] px-3 py-1.5 text-sm font-semibold text-white">{copied ? "Copied" : "Copy"}</span>
              </button>
            )}
            {!compact && c.terms && <p className="mt-2 text-[13px] leading-snug text-[#14201F]/65">{c.terms}</p>}
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-[13px] text-[#14201F]/60">
                {expired
                  ? "Expired"
                  : c.expires_at
                    ? `Valid till ${new Date(c.expires_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`
                    : ""}
                {c.issued_by && !compact ? <span className="block">via {c.issued_by}</span> : null}
              </span>
              {c.link && !expired && (
                <a href={/^[0-9a-f-]{36}$/i.test(c.id) ? `/api/go/${c.id}` : c.link} target="_blank" rel="noopener sponsored" className="shrink-0 rounded-xl bg-[#C2410C] px-4 py-2 font-semibold text-white">
                  Use it
                </a>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
}
