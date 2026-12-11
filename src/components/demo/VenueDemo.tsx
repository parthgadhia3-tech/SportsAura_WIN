"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { CouponCard, type MyCoupon } from "@/components/patron/Coupons";
import { PrimaryButton, GhostButton, inputClass } from "@/components/patron/ui";
import { RoughDay } from "@/components/patron/RoughDay";
import { trackDemo, type DemoEvent } from "@/lib/demoTrack";

/* ------------------------------------------------------------------ *
 * Venue demo. Everything here is sample data held in the browser:
 * no login, no database, nothing saved.
 * Features marked <Soon/> are planned and shown for the pitch only.
 * ------------------------------------------------------------------ */

type Venue = { name: string; short: string; tag?: string; offer: string; offerDetail: string; flash: string; flashDetail: string };

const VENUES: Record<string, Venue> = {
  "tap-andheri": {
    name: "TAP Andheri", short: "TAP", offer: "FREE FRIES", offerDetail: "with your next pitcher",
    flash: "HAPPY-HOUR PITCHERS", flashDetail: "for the next 10 minutes",
  },
  "irish-house": {
    name: "The Irish House", short: "Irish House", tag: "IRISH", offer: "FREE LOADED FRIES", offerDetail: "with your next order",
    flash: "HAPPY-HOUR PRICES", flashDetail: "for the next 10 minutes",
  },
  "social-goregaon": {
    name: "Goregaon Social", short: "Social", offer: "FREE NACHOS", offerDetail: "with your next round",
    flash: "2 + 1 ON BEERS", flashDetail: "for the next 10 minutes",
  },
};
const DEFAULT_VENUE: Venue = {
  name: "Your venue", short: "your venue", offer: "FREE STARTER", offerDetail: "with your next round",
  flash: "HAPPY-HOUR PRICES", flashDetail: "for the next 10 minutes",
};

/* A made-up brand, only to show where sponsors appear. Not a real company. */
const BRAND = { name: "FIZZORA", line: "Stay sharp. Stay fizzy.", kind: "example brand" };

const BRAND_LOGO = "/demo/fizzora-mark.svg";

function BrandMark({ size = 22 }: { size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={BRAND_LOGO} width={size} height={size} alt="" aria-hidden className="shrink-0" />;
}

/** The example brand's full logo: bottle-cap mark plus wordmark. */
function BrandLockup({ size = 40, dark = true, tagline = true }: { size?: number; dark?: boolean; tagline?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <BrandMark size={size} />
      <span className="leading-none">
        <span className={`block font-display font-extrabold tracking-[0.12em] ${dark ? "text-white" : "text-[#0B3B3C]"}`} style={{ fontSize: size * 0.62 }}>
          FIZZ<span className={dark ? "text-[#A3E635]" : "text-[#0F766E]"}>O</span>RA
        </span>
        {tagline && <span className={`mt-1 block font-semibold ${dark ? "text-[#9ff3e6]" : "text-[#0F766E]"}`} style={{ fontSize: Math.max(10, size * 0.26) }}>{BRAND.line}</span>}
      </span>
    </span>
  );
}

/** "Presented by FIZZORA" strip, used in every brand space. */
function BrandStrip({ label = "Presented by", className = "" }: { label?: string; className?: string }) {
  return (
    <div className={`flex items-center gap-2 rounded-lg bg-[#2DD4BF]/12 px-3 py-1.5 text-[12px] font-semibold text-[#9ff3e6] ${className}`}>
      <span>{label}</span>
      <BrandLockup size={20} tagline={false} />
      <span className="ml-auto text-[10px] font-medium uppercase tracking-wider opacity-60">Brand space</span>
    </div>
  );
}

type Q = { prompt: string; context: string; options: string[]; correct: number; moment?: string };
const QUESTIONS: Q[] = [
  { context: "Over 14 · MI 128/3", prompt: "Will the next over go for 10 or more runs?", options: ["Yes, 10 or more", "No, under 10"], correct: 0 },
  { context: "Over 16 · MI 151/4", prompt: "Will a wicket fall in the next 2 overs?", options: ["Yes", "No"], correct: 0, moment: "WICKET!" },
  { context: "Over 18.3 · MI 176/5", prompt: "How will the next ball end?", options: ["Dot ball", "1 to 3 runs", "Boundary", "Wicket"], correct: 1 },
];
const POINTS = 10;
const ANSWER_SECONDS = 15;

const TONIGHT = [
  { name: "Rohan", pts: 30 }, { name: "Aisha", pts: 20 }, { name: "Kabir", pts: 20 },
  { name: "Meera", pts: 10 }, { name: "Dev", pts: 10 }, { name: "Sana", pts: 0 },
];
const SEASON = [
  { name: "Aisha", pts: 210 }, { name: "Rohan", pts: 190 }, { name: "Kabir", pts: 160 },
  { name: "Meera", pts: 120 }, { name: "Dev", pts: 90 },
];
const HALL = [
  { name: "Aisha", match: "MI vs RCB", pts: 70 },
  { name: "Rohan", match: "CSK vs KKR", pts: 60 },
  { name: "Kabir", match: "MI vs GT", pts: 60 },
];

type Stage = "intro" | "name" | "play" | "board" | "champion" | "venue";

function makeCoupon(id: string, brand: string, offer: string, detail: string, code: string, terms: string, logo: string | null = null): MyCoupon {
  return {
    id, status: "issued", code, link: null, brand_name: brand, brand_logo: logo, offer, offer_detail: detail, terms,
    expires_at: null, created_at: "", issued_at: "", question_id: "", match_title: "Sample match", issued_by: null,
  };
}

function Soon() {
  return <span className="ml-2 inline-block rounded-full bg-[#7fe0c8]/15 px-2 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wider text-[#7fe0c8]">Coming soon</span>;
}

export function VenueDemo() {
  const params = useSearchParams();
  const vKey = (params.get("v") ?? "").toLowerCase();
  const venue = VENUES[vKey] ?? DEFAULT_VENUE;
  const trackKey = VENUES[vKey] ? vKey : "default";
  const ref = params.get("r");
  const tag = venue.tag ?? venue.short.replace(/\s+/g, "").toUpperCase().slice(0, 6);

  const [stage, setStage] = useState<Stage>("intro");
  const [nick, setNick] = useState("");
  const [qi, setQi] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [score, setScore] = useState(0);
  const [wins, setWins] = useState(0);
  const [left, setLeft] = useState(ANSWER_SECONDS);
  const [boardTab, setBoardTab] = useState<"tonight" | "season">("tonight");
  const track = (e: DemoEvent) => trackDemo(trackKey, ref, e);

  // Opened, then a ping every 30 seconds while the page is on screen (time spent), up to 20 minutes.
  useEffect(() => {
    trackDemo(trackKey, ref, "open");
    let n = 0;
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && n < 40) {
        n++;
        trackDemo(trackKey, ref, "ping");
      }
    }, 30000);
    return () => clearInterval(t);
  }, [trackKey, ref]);

  useEffect(() => {
    const map: Partial<Record<Stage, DemoEvent>> = { name: "start", play: "joined", board: "board", champion: "champion", venue: "venue" };
    const e = map[stage];
    if (e) trackDemo(trackKey, ref, e);
  }, [stage, trackKey, ref]);

  const coupons = useMemo(
    () => [
      makeCoupon("v", venue.name, venue.offer, venue.offerDetail, `${tag}-DEMO`, "Example of the venue's own offer. Show this at the bar."),
      makeCoupon("b", `${BRAND.name} (example brand)`, "BUY 1 GET 1", "on any FIZZORA drink", "FIZZ2X",
        "Example of a sponsor brand coupon. FIZZORA is a made-up brand for this demo; real brands and offers will differ.", BRAND_LOGO),
    ],
    [venue, tag],
  );
  const flashCoupon = useMemo(
    () => makeCoupon("f", `${venue.name} · flash offer`, venue.flash, venue.flashDetail, `${tag}-FLASH`, "Example of a moment offer the venue switches on at a big moment."),
    [venue, tag],
  );
  const earned = coupons.slice(0, Math.min(wins, 2));
  const q = QUESTIONS[qi];

  useEffect(() => {
    if (stage !== "play" || revealed || picked !== null) return;
    if (left <= 0) {
      const t = setTimeout(() => setRevealed(true), 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [stage, left, revealed, picked]);

  useEffect(() => {
    if (picked === null || revealed) return;
    const t = setTimeout(() => {
      setRevealed(true);
      trackDemo(trackKey, ref, (["q1", "q2", "q3"] as const)[Math.min(qi, 2)]);
      if (picked === q.correct) {
        setScore((s) => s + POINTS);
        setWins((w) => w + 1);
      }
    }, 1800);
    return () => clearTimeout(t);
  }, [picked, revealed, q, qi, trackKey, ref]);

  function next() {
    if (qi + 1 < QUESTIONS.length) {
      setQi(qi + 1); setPicked(null); setRevealed(false); setLeft(ANSWER_SECONDS);
    } else {
      setStage("board");
    }
  }
  function restart() {
    track("restart");
    setQi(0); setPicked(null); setRevealed(false); setScore(0); setWins(0); setLeft(ANSWER_SECONDS); setBoardTab("tonight"); setStage("intro");
  }

  const me = nick.trim() || "You";
  const rank = (list: { name: string; pts: number }[], mine: number) =>
    [...list, { name: me, pts: mine, me: true }].sort((a, b) => b.pts - a.pts || ("me" in a ? -1 : 1));
  const tonight = rank(TONIGHT, score);
  const season = rank(SEASON, 140 + score);
  const champ = tonight[0];
  const iWon = "me" in champ;

  const justWon = revealed && picked === q?.correct;
  const newCoupon = justWon && wins <= 2 ? coupons[wins - 1] : null;

  return (
    <main className="brand-canvas min-h-dvh px-5 pb-16 pt-[max(1.25rem,env(safe-area-inset-top))]">
      <div className="mx-auto w-full max-w-md">
        <p className="rounded-xl bg-[#7fe0c8]/12 px-3 py-2 text-center text-[13px] leading-snug text-[#7fe0c8]">
          Demo · sample match, players and offers. Brands, offers and design may change in the final product.
        </p>

        <header className="mt-4 flex items-center justify-between">
          <p className="font-display text-2xl font-bold text-brand">SportsAura</p>
          <span className="rounded-full border border-[#7fe0c8]/60 px-3 py-1 text-sm font-semibold text-[#7fe0c8]">{venue.name}</span>
        </header>

        {["name", "play", "board", "champion"].includes(stage) && (
          <Steps at={stage === "name" ? 0 : stage === "play" ? 1 : stage === "board" ? 2 : 3} />
        )}

        {stage === "intro" && (
          <section className="mt-8">
            <h1 className="font-display text-4xl font-extrabold leading-tight">
              Match night at {venue.name},<br /><span className="text-brand">as a live game.</span>
            </h1>
            <p className="mt-4 text-lg text-ink/75">
              This is what your guests see when they scan the QR on their table. It takes about 3 minutes.
            </p>
            <ol className="mt-6 space-y-3 text-[17px]">
              {[
                "Pick a nickname, no sign-up",
                "Answer 3 live questions, with a flash offer at the big moment",
                "Tonight's and the season leaderboard, plus coupons",
                "The champion card your winners share",
                "Brand spaces: where a sponsor shows up (example brand)",
                `Then: big-screen mode, Hall of Fame and what ${venue.short} gets`,
              ].map((t, i) => (
                <li key={t} className="flex items-center gap-3 rounded-xl bg-surface/70 p-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand font-display font-bold text-on-brand">{i + 1}</span>
                  {t}
                </li>
              ))}
            </ol>
            <PrimaryButton className="mt-8" onClick={() => setStage("name")}>Start the demo</PrimaryButton>
            <GhostButton className="mt-3" onClick={() => setStage("venue")}>Skip to what {venue.short} gets</GhostButton>
            <GhostButton className="mt-3" onClick={() => { setStage("venue"); setTimeout(() => document.getElementById("brand-spaces")?.scrollIntoView({ behavior: "smooth" }), 50); }}>
              Skip to brand spaces
            </GhostButton>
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
              <span className="tabular text-brand">{score} pts</span>
            </div>

            <div className="mt-3 rounded-2xl border border-[#1f5257] bg-surface p-5">
              {qi === 0 && <BrandStrip label="This question is brought to you by" className="mb-3" />}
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

            {revealed && q.moment && (
              <div className="mt-5 rounded-2xl border-2 border-brand bg-brand/10 p-4">
                <p className="font-display text-2xl font-extrabold text-brand">{q.moment} Flash offer at {venue.name}<Soon /></p>
                <p className="mb-3 mt-1 text-[15px] text-ink/75">Everyone playing gets this, right or wrong. The venue switches it on at the big moments.</p>
                <CouponCard c={flashCoupon} compact />
              </div>
            )}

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
            <RoughDay sport="cricket" className="mt-6" />
          </section>
        )}

        {stage === "board" && (
          <section className="mt-5">
            <h2 className="font-display text-3xl font-bold">{venue.name} leaderboard</h2>
            <BrandStrip className="mt-3" />
            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-black/25 p-1" role="tablist">
              {(["tonight", "season"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={boardTab === t} onClick={() => setBoardTab(t)}
                  className={`rounded-lg py-2.5 font-semibold ${boardTab === t ? "bg-brand text-on-brand" : "text-ink/70"}`}>
                  {t === "tonight" ? "Tonight" : "Season"}
                </button>
              ))}
            </div>
            <p className="mt-3 text-[15px] text-ink/65">
              {boardTab === "tonight"
                ? `Only guests at ${venue.short} are on this board.`
                : <>Points from every match played at {venue.short} this series. The season champion is crowned at the final.<Soon /></>}
            </p>
            <Board rows={boardTab === "tonight" ? tonight : season} />

            <h3 className="mt-8 font-display text-2xl font-bold">Your coupons</h3>
            {earned.length ? (
              <div className="mt-3 space-y-4">{earned.map((c) => <CouponCard key={c.id} c={c} />)}</div>
            ) : (
              <>
                <p className="mt-1 text-ink/65">No right answers this time. Here&apos;s what a winner gets:</p>
                <div className="mt-3"><CouponCard c={coupons[0]} /></div>
              </>
            )}

            <PrimaryButton className="mt-8" onClick={() => setStage("champion")}>See tonight&apos;s champion</PrimaryButton>
          </section>
        )}

        {stage === "champion" && (
          <section className="mt-6">
            <h2 className="font-display text-3xl font-bold">Tonight&apos;s champion<Soon /></h2>
            <p className="mt-1 text-ink/65">
              {iWon ? "That's you! Share your card." : `${champ.name} won tonight. Top the board and this card is yours.`}
            </p>
            <ChampionCard venue={venue.name} name={champ.name} pts={champ.pts} sponsored />
            <PrimaryButton className="mt-6" onClick={() => {
              const text = `I'm the Champion of ${venue.name} on SportsAura! Play live at your next match night.`;
              if (navigator.share) navigator.share({ text, url: location.href }).catch(() => undefined);
              else navigator.clipboard?.writeText(`${text} ${location.href}`).catch(() => undefined);
            }}>
              Share to Instagram or WhatsApp
            </PrimaryButton>
            <p className="mt-2 text-center text-sm text-ink/55">Every share advertises {venue.name}.</p>
            <GhostButton className="mt-6" onClick={() => setStage("venue")}>Now see what {venue.short} gets</GhostButton>
          </section>
        )}

        {stage === "venue" && <VenueView venue={venue} coupon={coupons[0]} tonight={tonight} onRestart={restart} onBrandSpaces={() => track("brand_spaces")} />}
      </div>
    </main>
  );
}

function Steps({ at }: { at: number }) {
  return (
    <div className="mt-5 flex gap-2" aria-hidden>
      {["Join", "Play", "Win", "Share"].map((s, i) => (
        <div key={s} className="flex-1">
          <div className={`h-1.5 rounded-full ${i <= at ? "bg-brand" : "bg-ink/15"}`} />
          <p className={`mt-1 text-xs font-semibold ${i <= at ? "text-brand" : "text-ink/40"}`}>{s}</p>
        </div>
      ))}
    </div>
  );
}

function Board({ rows }: { rows: { name: string; pts: number; me?: boolean }[] }) {
  return (
    <ol className="mt-3 overflow-hidden rounded-2xl border border-[#1f5257] bg-surface">
      {rows.map((p, i) => (
        <li key={p.name + i} className={`flex items-center justify-between px-4 py-3 ${p.me ? "bg-brand/15 font-bold text-brand" : ""} ${i ? "border-t border-[#1f5257]" : ""}`}>
          <span>{i === 0 ? "🏆 " : `${i + 1}. `}{p.name}{p.me ? " (you)" : ""}</span>
          <span className="tabular">{p.pts}</span>
        </li>
      ))}
    </ol>
  );
}

function ChampionCard({ venue, name, pts, small, sponsored }: { venue: string; name: string; pts: number; small?: boolean; sponsored?: boolean }) {
  return (
    <div className={`relative mt-4 overflow-hidden rounded-3xl bg-gradient-to-br from-[#ffb020] to-[#ff8a00] text-[#0a0a0a] ${small ? "p-4" : "p-6"}`}>
      <div className="absolute -right-10 -top-10 size-40 rounded-full border-[18px] border-black/10" aria-hidden />
      <p className="text-xs font-extrabold uppercase tracking-[0.2em]">Champion of</p>
      <p className={`font-display font-extrabold leading-none ${small ? "text-xl" : "text-3xl"}`}>{venue}</p>
      <p className={`mt-4 font-display font-extrabold leading-none ${small ? "text-3xl" : "text-5xl"}`}>{name}</p>
      <p className="mt-2 font-semibold">{pts} points · MI vs CSK (sample)</p>
      <p className="mt-4 text-sm font-bold opacity-70">SportsAura · play live at match nights</p>
      {sponsored && (
        <p className="mt-3 flex items-center gap-2 border-t border-black/15 pt-3 text-xs font-bold">
          <BrandMark size={16} /> Champion prize by {BRAND.name}
        </p>
      )}
    </div>
  );
}

function Section({ title, children, soon }: { title: string; children: ReactNode; soon?: boolean }) {
  return (
    <div className="mt-8">
      <h3 className="font-display text-2xl font-bold">{title}{soon && <Soon />}</h3>
      {children}
    </div>
  );
}

function VenueView({ venue, coupon, tonight, onRestart, onBrandSpaces }: {
  venue: Venue; coupon: MyCoupon; tonight: { name: string; pts: number; me?: boolean }[]; onRestart: () => void; onBrandSpaces: () => void;
}) {
  // Count "saw the brand spaces" once the section scrolls into view.
  useEffect(() => {
    const el = document.getElementById("brand-spaces");
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es.some((x) => x.isIntersecting)) {
        onBrandSpaces();
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [onBrandSpaces]);
  const benefits = [
    { t: "Guests stay for the whole match", d: "A question every few minutes keeps eyes on your screen and tables full through the second innings." },
    { t: `Your own ${venue.short} leaderboards`, d: "Tonight's board and a season board across the series. Regulars come back to defend their spot." },
    { t: "Your offers inside the game", d: "Winners get your offer on their phone. Flash offers at big moments push orders when the room is loudest." },
    { t: "Free promotion", d: "Champion cards and the Hall of Fame get shared on Instagram and WhatsApp, with your name on them." },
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

      <Section title="Big-screen mode" soon>
        <p className="mt-1 text-[15px] text-ink/65">Between overs, your TV shows the live question and your leaderboard, so the whole room plays together.</p>
        <div className="mt-3 rounded-2xl bg-[#050d0e] p-2 shadow-xl ring-2 ring-[#2a4a4e]">
          <div className="grid aspect-video grid-cols-[1.4fr_1fr] gap-3 rounded-xl bg-gradient-to-br from-[#1f5257] to-[#0c2427] p-3">
            <div className="flex flex-col justify-between">
              <p className="text-[10px] font-bold text-[#7fe0c8]">LIVE AT {venue.name.toUpperCase()}</p>
              <p className="font-display text-lg font-extrabold leading-tight">Will a wicket fall in the next 2 overs?</p>
              <div className="flex gap-2 text-[11px] font-bold">
                <span className="rounded-md bg-brand px-2 py-1 text-on-brand">YES 62%</span>
                <span className="rounded-md bg-black/30 px-2 py-1">NO 38%</span>
              </div>
              <p className="text-[10px] text-ink/70">Scan the table QR to join</p>
            </div>
            <div className="rounded-lg bg-black/25 p-2 text-[11px]">
              <p className="mb-1 font-bold text-brand">TONIGHT</p>
              {tonight.slice(0, 5).map((p, i) => (
                <p key={p.name + i} className="flex justify-between py-0.5"><span>{i + 1}. {p.name}</span><span>{p.pts}</span></p>
              ))}
            </div>
          </div>
          <div className="mt-1.5 flex items-center justify-between rounded-lg bg-[#0B3B3C] px-3 py-1.5">
            <span className="text-[9px] font-semibold uppercase tracking-widest text-[#9ff3e6]">Tonight&apos;s game presented by</span>
            <BrandLockup size={18} tagline={false} />
          </div>
        </div>
      </Section>

      <div id="brand-spaces" className="scroll-mt-4" />
      <Section title="Brand spaces">
        <p className="mt-1 text-[15px] text-ink/65">
          Where a sponsor appears in the game. Shown here with <b>{BRAND.name}</b>, a made-up {BRAND.kind}. Any brand can take these spaces:
          food delivery, drinks, apparel, telecom or a brand {venue.short} already works with.
        </p>
        <div className="mt-4 overflow-hidden rounded-2xl border border-[#1f5257]">
          <p className="bg-surface px-4 pt-3 text-sm font-semibold text-ink/70">The brand&apos;s logo, as it appears</p>
          <div className="grid grid-cols-2">
            <div className="flex items-center justify-center bg-surface px-3 py-6"><BrandLockup size={34} /></div>
            <div className="flex items-center justify-center bg-[#F4FFFB] px-3 py-6"><BrandLockup size={34} dark={false} /></div>
          </div>
          <div className="flex items-end justify-around gap-2 bg-surface px-3 pb-4 pt-2 text-center text-[11px] text-ink/60">
            <span className="flex flex-col items-center gap-1.5"><span className="flex size-14 items-center justify-center rounded-xl bg-white p-1.5"><BrandMark size={44} /></span>Coupon tile</span>
            <span className="flex flex-col items-center gap-1.5"><BrandLockup size={22} tagline={false} />Leaderboard strip</span>
            <span className="flex flex-col items-center gap-1.5"><BrandMark size={18} />Small badge</span>
          </div>
          <p className="border-t border-[#1f5257] bg-surface px-4 py-2.5 text-[13px] text-ink/60">
            A real sponsor sends its logo file (SVG or PNG). We place it in these sizes on dark and light backgrounds.
          </p>
        </div>

        <div className="mt-4 space-y-3">
          {[
            { t: "Sponsored question", d: "\"This question is brought to you by…\" on chosen questions, at peak attention.", m: <BrandStrip label="This question is brought to you by" /> },
            { t: "Leaderboard title", d: "Tonight's and the season board carry the sponsor's name all night.", m: <BrandStrip /> },
            { t: "Coupon for every right answer", d: "The brand's own offer lands on the winner's phone, with a link to its app or site.", m: <CouponCard c={makeCoupon("bs", `${BRAND.name} (example brand)`, "BUY 1 GET 1", "on any FIZZORA drink", "FIZZ2X", "Example only.", BRAND_LOGO)} compact /> },
            { t: "Wicket and six moments", d: "A flash offer from the brand when the room is loudest.", m: <BrandStrip label="Wicket moment by" /> },
            { t: "Champion card and prize", d: "Every shared champion card shows the prize sponsor on Instagram and WhatsApp.", m: <ChampionCard venue={venue.name} name="Rohan" pts={150} small sponsored /> },
            { t: "Big screen in the venue", d: "The sponsor's logo on the TV between overs, next to the live question.", m: <BrandStrip label="On screen with" /> },
          ].map((x, i) => (
            <div key={x.t} className="rounded-2xl border border-[#1f5257] bg-surface p-4">
              <p className="flex items-center gap-2 text-lg font-bold"><span className="flex size-7 items-center justify-center rounded-full bg-[#2DD4BF] font-display text-sm text-[#0B3B3C]">{i + 1}</span>{x.t}</p>
              <p className="mb-3 mt-1 text-[15px] text-ink/70">{x.d}</p>
              {x.m}
            </div>
          ))}
        </div>
        <div className="mt-4 rounded-2xl border border-[#2DD4BF]/40 bg-[#2DD4BF]/8 p-4 text-[15px]">
          <p className="font-bold text-[#9ff3e6]">What the brand gets</p>
          <p className="mt-1 text-ink/75">A report after every match night: how many guests saw each space, coupons won and taps on its offer. Counts only, never any guest&apos;s personal details.</p>
        </div>
      </Section>

      <Section title="Your offer, as guests see it">
        <div className="mt-3"><CouponCard c={coupon} compact /></div>
      </Section>

      <Section title={`${venue.name} Hall of Fame`} soon>
        <p className="mt-1 text-[15px] text-ink/65">Every match champion, on a page you can share and show on your screen. Photos only if the winner agrees.</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {HALL.map((h) => (
            <div key={h.name} className="rounded-2xl bg-gradient-to-br from-[#ffb020] to-[#ff8a00] p-3 text-[#0a0a0a]">
              <p className="text-[10px] font-extrabold uppercase tracking-widest">Champion</p>
              <p className="font-display text-xl font-extrabold leading-tight">{h.name}</p>
              <p className="mt-1 text-[11px] font-semibold">{h.match} · {h.pts} pts</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="The recap you get next day">
        <p className="mt-1 text-sm text-ink/55">Sample numbers, to show the format only.</p>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {[["Guests who played", "48"], ["Answers played", "860"], [`${venue.short} offers won`, "21"], ["Champion", "Rohan · 150"]].map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-surface p-4">
              <p className="tabular font-display text-2xl font-bold text-brand">{v}</p>
              <p className="mt-1 text-sm text-ink/65">{k}</p>
            </div>
          ))}
        </div>
      </Section>

      <div className="mt-8 rounded-2xl bg-brand p-5 text-on-brand">
        <p className="font-display text-2xl font-extrabold">One free match night</p>
        <p className="mt-2 text-[16px]">Pick any upcoming match. We set up before the toss and share the recap the next day. Reply to Parth on WhatsApp to book it.</p>
      </div>

      <GhostButton className="mt-4" onClick={onRestart}>Play the demo again</GhostButton>
      <p className="mt-6 text-center text-xs text-ink/45">Free to play · no money involved · 18+ only</p>
    </section>
  );
}
