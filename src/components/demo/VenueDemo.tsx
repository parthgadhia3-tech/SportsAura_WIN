"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CouponCard, type MyCoupon } from "@/components/patron/Coupons";
import { PrimaryButton, GhostButton, inputClass } from "@/components/patron/ui";

/* ------------------------------------------------------------------ *
 * Venue demo. Everything here is sample data held in the browser:
 * no login, no database, nothing saved.
 * ------------------------------------------------------------------ */

type Venue = { name: string; short: string; offer: string; offerDetail: string };

const VENUES: Record<string, Venue> = {
  "tap-andheri": { name: "TAP Andheri", short: "TAP", offer: "FREE FRIES", offerDetail: "with your next pitcher" },
};
const DEFAULT_VENUE: Venue = { name: "Your venue", short: "Your venue", offer: "FREE STARTER", offerDetail: "with your next round" };

type Q = { prompt: string; context: string; options: string[]; correct: number };
const QUESTIONS: Q[] = [
  { context: "Over 14 · MI 128/3", prompt: "Will the next over go for 10 or more runs?", options: ["Yes, 10 or more", "No, under 10"], correct: 0 },
  { context: "Over 16 · MI 151/4", prompt: "Will a wicket fall in the next 2 overs?", options: ["Yes", "No"], correct: 1 },
  { context: "Over 18.3 · MI 176/5", prompt: "How will the next ball end?", options: ["Dot ball", "1 to 3 runs", "Boundary", "Wicket"], correct: 1 },
];
const POINTS = 10;
const ANSWER_SECONDS = 15;

const CROWD = [
  { name: "Rohan", pts: 30 },
  { name: "Aisha", pts: 20 },
  { name: "Kabir", pts: 20 },
  { name: "Meera", pts: 10 },
  { name: "Dev", pts: 10 },
  { name: "Sana", pts: 0 },
];

type Stage = "intro" | "name" | "play" | "board" | "venue";

function makeCoupon(id: string, brand: string, offer: string, detail: string, code: string, terms: string): MyCoupon {
  return {
    id, status: "issued", code, link: null, brand_name: brand, brand_logo: null, offer, offer_detail: detail, terms,
    expires_at: null, created_at: "", issued_at: "", question_id: "", match_title: "Sample match", issued_by: null,
  };
}

export function VenueDemo() {
  const params = useSearchParams();
  const venue = VENUES[(params.get("v") ?? "").toLowerCase()] ?? DEFAULT_VENUE;

  const [stage, setStage] = useState<Stage>("intro");
  const [nick, setNick] = useState("");
  const [qi, setQi] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [score, setScore] = useState(0);
  const [wins, setWins] = useState(0);
  const [left, setLeft] = useState(ANSWER_SECONDS);

  const coupons = useMemo(
    () => [
      makeCoupon("v", venue.name, venue.offer, venue.offerDetail, `${venue.short.replace(/\s+/g, "").toUpperCase().slice(0, 6)}-DEMO`,
        "Example of the venue's own offer. Show this at the bar."),
      makeCoupon("b", "Crunch Box (example brand)", "20% OFF", "on your first order", "CRUNCH20",
        "Example of a partner brand coupon. Brands and offers in the final product will differ."),
    ],
    [venue],
  );
  const earned = coupons.slice(0, Math.min(wins, 2));

  const q = QUESTIONS[qi];

  // Answer timer
  useEffect(() => {
    if (stage !== "play" || revealed) return;
    if (left <= 0) {
      const t = setTimeout(() => setRevealed(true), 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [stage, left, revealed]);

  // After an answer, the "over" plays out, then the result shows.
  useEffect(() => {
    if (picked === null || revealed) return;
    const t = setTimeout(() => {
      setRevealed(true);
      if (picked === q.correct) {
        setScore((s) => s + POINTS);
        setWins((w) => w + 1);
      }
    }, 1800);
    return () => clearTimeout(t);
  }, [picked, revealed, q]);

  function next() {
    if (qi + 1 < QUESTIONS.length) {
      setQi(qi + 1);
      setPicked(null);
      setRevealed(false);
      setLeft(ANSWER_SECONDS);
    } else {
      setStage("board");
    }
  }

  function restart() {
    setQi(0); setPicked(null); setRevealed(false); setScore(0); setWins(0); setLeft(ANSWER_SECONDS); setStage("intro");
  }

  const me = nick.trim() || "You";
  const board = [...CROWD, { name: me, pts: score, me: true }].sort((a, b) => b.pts - a.pts || (("me" in a) ? -1 : 1));
  const justWon = revealed && picked === q?.correct;
  const newCoupon = justWon && wins <= 2 ? coupons[wins - 1] : null;

  return (
    <main className="brand-canvas min-h-dvh px-5 pb-16 pt-[max(1.25rem,env(safe-area-inset-top))]">
      <div className="mx-auto w-full max-w-md">
        <DemoBanner />

        <header className="mt-4 flex items-center justify-between">
          <p className="font-display text-2xl font-bold text-brand">SportsAura</p>
          <span className="rounded-full border border-[#7fe0c8]/60 px-3 py-1 text-sm font-semibold text-[#7fe0c8]">{venue.name}</span>
        </header>

        {stage !== "intro" && stage !== "venue" && (
          <Steps at={stage === "name" ? 0 : stage === "play" ? 1 : 2} />
        )}

        {stage === "intro" && (
          <section className="mt-8">
            <h1 className="font-display text-4xl font-extrabold leading-tight">
              Match night at {venue.name},<br /><span className="text-brand">as a live game.</span>
            </h1>
            <p className="mt-4 text-lg text-ink/75">
              This is what your guests see when they scan the QR on their table. It takes about 2 minutes.
            </p>
            <ol className="mt-6 space-y-3 text-[17px]">
              {["Pick a nickname, no sign-up", "Answer 3 live questions from a sample match", `See the ${venue.short} leaderboard and coupons`, `Then see what ${venue.short} gets`].map((t, i) => (
                <li key={t} className="flex items-center gap-3 rounded-xl bg-surface/70 p-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand font-display font-bold text-on-brand">{i + 1}</span>
                  {t}
                </li>
              ))}
            </ol>
            <PrimaryButton className="mt-8" onClick={() => setStage("name")}>Start the demo</PrimaryButton>
            <GhostButton className="mt-3" onClick={() => setStage("venue")}>Skip to what {venue.short} gets</GhostButton>
          </section>
        )}

        {stage === "name" && (
          <section className="mt-6">
            <h2 className="font-display text-3xl font-bold">Welcome to {venue.name}</h2>
            <p className="mt-2 text-ink/70">Tonight: Mumbai vs Chennai (sample match)</p>
            <label className="mt-6 block text-sm font-semibold text-ink/70" htmlFor="nick">Your nickname</label>
            <input id="nick" className={`${inputClass} mt-2`} placeholder="e.g. Sachin fan" maxLength={20} value={nick} onChange={(e) => setNick(e.target.value)} />
            <p className="mt-2 text-sm text-ink/55">The real app asks for a phone number once. The demo skips that.</p>
            <PrimaryButton className="mt-6" onClick={() => setStage("play")}>Join the game</PrimaryButton>
          </section>
        )}

        {stage === "play" && q && (
          <section className="mt-5">
            <div className="flex items-center justify-between text-sm font-semibold">
              <span className="flex items-center gap-2"><span className="size-2.5 animate-pulse rounded-full bg-red-500" />LIVE · MI vs CSK</span>
              <span className="text-brand tabular">{score} pts</span>
            </div>

            <div className="mt-3 rounded-2xl border border-[#1f5257] bg-surface p-5">
              <p className="text-sm text-[#7fe0c8]">Question {qi + 1} of {QUESTIONS.length} · {q.context}</p>
              <p className="mt-2 font-display text-2xl font-bold leading-snug">{q.prompt}</p>
              {!revealed && picked === null && (
                <div className="mt-4 h-2 overflow-hidden rounded-full bg-black/30" aria-label={`${left} seconds left`}>
                  <div className="h-full bg-[#7fe0c8] transition-all duration-1000 ease-linear" style={{ width: `${(left / ANSWER_SECONDS) * 100}%` }} />
                </div>
              )}
              <div className="mt-4 space-y-2.5">
                {q.options.map((o, i) => {
                  const isPick = picked === i;
                  const isRight = revealed && i === q.correct;
                  const isWrong = revealed && isPick && i !== q.correct;
                  return (
                    <button
                      key={o}
                      disabled={picked !== null || revealed}
                      onClick={() => setPicked(i)}
                      className={`flex w-full items-center justify-between rounded-xl border-2 px-4 py-3.5 text-left text-[17px] font-semibold transition
                        ${isRight ? "border-emerald-400 bg-emerald-400/15" : isWrong ? "border-red-400 bg-red-400/10" : isPick ? "border-brand bg-brand text-on-brand" : "border-[#1f5257] bg-black/20"}`}
                    >
                      {o}
                      <span>{isRight ? "✓" : isWrong ? "✗" : isPick ? "•" : ""}</span>
                    </button>
                  );
                })}
              </div>
              {picked !== null && !revealed && (
                <p className="mt-4 flex items-center gap-2 text-ink/70" role="status">
                  <span className="size-2 animate-pulse rounded-full bg-brand" /> Locked in. Watching the screen…
                </p>
              )}
              {revealed && (
                <p className={`mt-4 font-semibold ${justWon ? "text-emerald-300" : "text-ink/75"}`} role="status">
                  {justWon ? `Right! +${POINTS} points` : picked === null ? "Time's up. Be quicker on the next one!" : `Not this time. It was "${q.options[q.correct]}".`}
                </p>
              )}
            </div>

            {newCoupon && (
              <div className="mt-5">
                <p className="mb-2 font-semibold text-brand">And a coupon for you</p>
                <CouponCard c={newCoupon} compact />
              </div>
            )}

            {revealed && (
              <PrimaryButton className="mt-6" onClick={next}>
                {qi + 1 < QUESTIONS.length ? "Next question" : "See the leaderboard"}
              </PrimaryButton>
            )}
          </section>
        )}

        {stage === "board" && (
          <section className="mt-5">
            <h2 className="font-display text-3xl font-bold">{venue.name} · tonight</h2>
            <p className="mt-1 text-ink/65">Only guests at {venue.short} are on this board. It can also go up on your big screen.</p>
            <ol className="mt-4 overflow-hidden rounded-2xl border border-[#1f5257] bg-surface">
              {board.map((p, i) => (
                <li key={p.name + i} className={`flex items-center justify-between px-4 py-3 ${"me" in p ? "bg-brand/15 font-bold text-brand" : ""} ${i ? "border-t border-[#1f5257]" : ""}`}>
                  <span>{i + 1}. {p.name}{"me" in p ? " (you)" : ""}</span>
                  <span className="tabular">{p.pts}</span>
                </li>
              ))}
            </ol>

            <h3 className="mt-8 font-display text-2xl font-bold">Your coupons</h3>
            {earned.length ? (
              <div className="mt-3 space-y-4">{earned.map((c) => <CouponCard key={c.id} c={c} />)}</div>
            ) : (
              <>
                <p className="mt-1 text-ink/65">No right answers this time. Here&apos;s what a winner gets:</p>
                <div className="mt-3"><CouponCard c={coupons[0]} /></div>
              </>
            )}

            <PrimaryButton className="mt-8" onClick={() => setStage("venue")}>Now see what {venue.short} gets</PrimaryButton>
            <GhostButton className="mt-3" onClick={restart}>Play again</GhostButton>
          </section>
        )}

        {stage === "venue" && <VenueView venue={venue} coupon={coupons[0]} onRestart={restart} />}
      </div>
    </main>
  );
}

function DemoBanner() {
  return (
    <p className="rounded-xl bg-[#7fe0c8]/12 px-3 py-2 text-center text-[13px] leading-snug text-[#7fe0c8]">
      Demo · sample match, players and offers. Brands, offers and design may change in the final product.
    </p>
  );
}

function Steps({ at }: { at: number }) {
  return (
    <div className="mt-5 flex gap-2" aria-hidden>
      {["Join", "Play", "Win"].map((s, i) => (
        <div key={s} className="flex-1">
          <div className={`h-1.5 rounded-full ${i <= at ? "bg-brand" : "bg-ink/15"}`} />
          <p className={`mt-1 text-xs font-semibold ${i <= at ? "text-brand" : "text-ink/40"}`}>{s}</p>
        </div>
      ))}
    </div>
  );
}

function VenueView({ venue, coupon, onRestart }: { venue: Venue; coupon: MyCoupon; onRestart: () => void }) {
  const benefits = [
    { t: "Guests stay for the whole match", d: "A question every few minutes keeps eyes on your screen, and tables full through the second innings." },
    { t: `Your own ${venue.short} leaderboard`, d: "Crown the top player of the night. Regulars come back to defend their spot over the season." },
    { t: "Your offer inside the game", d: "Winners get your offer on their phone and show it at the bar. You choose the offer and how many go out." },
    { t: "Zero work for your staff", d: "We bring the QR table cards and run the questions. Someone from SportsAura is there on pilot night." },
  ];
  return (
    <section className="mt-6">
      <h2 className="font-display text-3xl font-bold">What {venue.short} gets</h2>

      <div className="mt-4 space-y-3">
        {benefits.map((b, i) => (
          <div key={b.t} className="flex gap-3 rounded-2xl border border-[#1f5257] bg-surface p-4">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand font-display font-bold text-on-brand">{i + 1}</span>
            <div><p className="text-lg font-bold">{b.t}</p><p className="mt-1 text-[15px] text-ink/70">{b.d}</p></div>
          </div>
        ))}
      </div>

      <h3 className="mt-8 font-display text-2xl font-bold">Your offer, as guests see it</h3>
      <div className="mt-3"><CouponCard c={coupon} compact /></div>

      <h3 className="mt-8 font-display text-2xl font-bold">The recap you get next day</h3>
      <p className="mt-1 text-sm text-ink/55">Sample numbers, to show the format only.</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {[["Guests who played", "48"], ["Answers played", "860"], [`${venue.short} offers won`, "21"], ["Top player", "Rohan · 150"]].map(([k, v]) => (
          <div key={k} className="rounded-2xl bg-surface p-4">
            <p className="font-display text-2xl font-bold text-brand tabular">{v}</p>
            <p className="mt-1 text-sm text-ink/65">{k}</p>
          </div>
        ))}
      </div>

      <div className="mt-8 rounded-2xl bg-brand p-5 text-on-brand">
        <p className="font-display text-2xl font-extrabold">One free match night</p>
        <p className="mt-2 text-[16px]">Pick any upcoming match. We set up before the toss and share the recap the next day. Reply to Parth on WhatsApp to book it.</p>
      </div>

      <GhostButton className="mt-4" onClick={onRestart}>Play the demo again</GhostButton>
      <p className="mt-6 text-center text-xs text-ink/45">Free to play · no money involved · 18+ only</p>
    </section>
  );
}
