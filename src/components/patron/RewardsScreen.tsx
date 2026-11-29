"use client";

import Link from "next/link";
import { useState } from "react";
import { PlayShell } from "@/components/play/shared";
import { AppNav } from "@/components/AppNav";
import { CouponCard, useMyCoupons } from "./Coupons";
import { Spinner } from "./ui";

/** Every coupon the player has won, newest first. */
export function RewardsScreen() {
  return (
    <>
      <PlayShell heading="Your rewards" intro="Sign in with your mobile number to see the coupons you've won.">
        {() => <List />}
      </PlayShell>
      <AppNav />
    </>
  );
}

function List() {
  const { coupons } = useMyCoupons();
  const [now] = useState(() => Date.now());
  const active = (coupons ?? []).filter((c) => !c.expires_at || new Date(c.expires_at).getTime() > now);
  const expired = (coupons ?? []).filter((c) => c.expires_at && new Date(c.expires_at).getTime() <= now);

  return (
    <main className="mx-auto max-w-md px-5 pb-32 pt-[max(2.5rem,env(safe-area-inset-top))]">
      <p className="text-sm font-semibold uppercase tracking-widest text-brand">Rewards</p>
      <h1 className="mt-2 font-display text-5xl font-bold leading-[0.95]">Your coupons</h1>
      {coupons === null ? (
        <div className="mt-8">
          <Spinner label="Loading your coupons" />
        </div>
      ) : coupons.length === 0 ? (
        <div className="mt-6 rounded-3xl border border-ink/15 p-6">
          <p className="font-display text-2xl font-bold">Nothing here yet</p>
          <p className="mt-2 text-[17px] text-ink/70">In events with coupons on, every right answer wins one. They land here straight away.</p>
          <Link href="/live" className="mt-5 block rounded-2xl bg-brand py-3 text-center font-display text-xl font-bold text-on-brand">Go to Live</Link>
        </div>
      ) : (
        <>
          <ul className="mt-6 flex flex-col gap-3">
            {active.map((c) => (
              <li key={c.id}>
                <CouponCard c={c} />
                <p className="mt-1 px-1 text-xs text-ink/55">
                  Won in {c.match_title}, {new Date(c.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                </p>
              </li>
            ))}
          </ul>
          {expired.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 font-display text-xl font-semibold text-ink/70">Expired</h2>
              <ul className="flex flex-col gap-3">
                {expired.map((c) => (
                  <li key={c.id}>
                    <CouponCard c={c} compact />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="mt-8 text-center text-xs text-ink/50">Coupons are issued by the partner named on each one and follow their terms.</p>
        </>
      )}
    </main>
  );
}
