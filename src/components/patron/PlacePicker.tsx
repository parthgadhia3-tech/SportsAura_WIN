"use client";

import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/copy";
import { ErrorNote, Field, GhostButton, PrimaryButton, inputClass } from "./ui";

export type HomePick = { place: string; district_id: number; board: string; state: string; label: string };
type Hit = { name: string; district_id: number; district: string; board: string; state: string; label: string };
type District = { id: number; state: string; name: string; board: string };

const KEY = "sa_home_v1";

/** The place picked before signing in, kept on this phone until it is saved to the account. */
export function storedHome(): HomePick | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as HomePick | null;
    return v && typeof v.district_id === "number" && typeof v.place === "string" ? v : null;
  } catch {
    return null;
  }
}
export function storeHome(h: HomePick | null) {
  try {
    if (h) localStorage.setItem(KEY, JSON.stringify(h));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the picker simply asks again after sign-in */
  }
}

/** Save the home to the signed-in account. Returns an error message, or null. */
export async function saveHome(h: HomePick): Promise<string | null> {
  const { error } = await supabase().rpc("set_home_place", { p_place: h.place, p_district: h.district_id });
  if (!error) return null;
  const m = error.message.match(/home_locked: (.*)$/);
  return m ? `You changed your city recently. ${m[1].replace("you can", "You can")}.` : friendlyError(error);
}

/**
 * "Where do you play from?" Search every place in India (city, town, village,
 * area). If it isn't listed, type it and pick the district.
 */
export function PlacePicker({
  heading = "Where are you playing from?",
  intro = "Pick your city, town or village. You'll compete on your city's and state's leaderboards as well as all of India.",
  cta = "Continue",
  step,
  onPick,
  onCancel,
}: {
  heading?: string;
  intro?: string;
  cta?: string;
  step?: string;
  onPick: (h: HomePick) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [chosen, setChosen] = useState<Hit | null>(null);
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);

  useEffect(() => {
    if (chosen || manual) return;
    const term = q.trim();
    if (term.length < 2) {
      setHits(null);
      return;
    }
    const n = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/places?q=${encodeURIComponent(term)}`);
        const body = (await res.json()) as { results: Hit[] };
        if (n === seq.current) setHits(body.results ?? []);
      } catch {
        if (n === seq.current) setHits([]);
      }
    }, 180);
    return () => clearTimeout(t);
  }, [q, chosen, manual]);

  async function done(h: HomePick) {
    setBusy(true);
    setError("");
    try {
      await onPick(h);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 pb-10 pt-12">
      <div>
        {step && <p className="text-sm font-semibold uppercase tracking-widest text-ink/60">{step}</p>}
        <h1 className="mt-1 font-display text-4xl font-bold leading-tight">{heading}</h1>
        <p className="mt-3 text-[17px] text-ink/75">{intro}</p>
      </div>

      {manual ? (
        <ManualPlace initial={q} busy={busy} onBack={() => setManual(false)} onDone={done} cta={cta} />
      ) : chosen ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-2xl bg-surface/70 p-4">
            <p className="text-sm text-ink/60">You picked</p>
            <p className="text-xl font-semibold">{chosen.label}</p>
            <p className="mt-2 text-sm text-ink/70">
              Leaderboards: <b>{chosen.board}</b>, <b>{chosen.state}</b> and <b>India</b>
            </p>
          </div>
          <ErrorNote>{error}</ErrorNote>
          <PrimaryButton
            disabled={busy}
            onClick={() => done({ place: chosen.name, district_id: chosen.district_id, board: chosen.board, state: chosen.state, label: chosen.label })}
          >
            {busy ? "Saving" : cta}
          </PrimaryButton>
          <GhostButton type="button" onClick={() => setChosen(null)}>Pick a different place</GhostButton>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Field label="City, town or village" hint="Type at least 2 letters, e.g. Andheri, Nashik, Kothrud">
            <input
              className={inputClass}
              autoFocus
              autoComplete="address-level2"
              placeholder="Start typing your place"
              maxLength={60}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-controls="place-results"
            />
          </Field>
          {hits && (
            <ul id="place-results" className="flex max-h-[45dvh] flex-col gap-1 overflow-y-auto" role="listbox" aria-label="Places">
              {hits.map((h) => (
                <li key={`${h.name}-${h.district_id}`}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="w-full rounded-xl bg-surface/60 px-4 py-3 text-left text-[17px] hover:bg-surface"
                    onClick={() => setChosen(h)}
                  >
                    {h.label}
                  </button>
                </li>
              ))}
              {hits.length === 0 && <li className="px-1 py-2 text-ink/70">No match yet. Check the spelling, or add it below.</li>}
            </ul>
          )}
          <button type="button" className="self-start text-[15px] font-semibold text-brand underline" onClick={() => setManual(true)}>
            My place isn&apos;t listed
          </button>
          {onCancel && <GhostButton type="button" onClick={onCancel}>Cancel</GhostButton>}
        </div>
      )}
    </div>
  );
}

function ManualPlace({ initial, busy, cta, onBack, onDone }: { initial: string; busy: boolean; cta: string; onBack: () => void; onDone: (h: HomePick) => void }) {
  const [name, setName] = useState(initial);
  const [list, setList] = useState<District[] | null>(null);
  const [state, setState] = useState("");
  const [district, setDistrict] = useState("");

  useEffect(() => {
    fetch("/api/places/districts")
      .then((r) => r.json() as Promise<{ districts: District[] }>)
      .then((j) => setList(j.districts ?? []))
      .catch(() => setList([]));
  }, []);

  const states = [...new Set((list ?? []).map((d) => d.state))];
  const dists = (list ?? []).filter((d) => d.state === state);
  const pick = dists.find((d) => String(d.id) === district);
  const ready = name.trim().length >= 2 && !!pick;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && pick) onDone({ place: name.trim(), district_id: pick.id, board: pick.board, state: pick.state, label: `${name.trim()}, ${pick.name}, ${pick.state}` });
      }}
    >
      <Field label="Your place">
        <input className={inputClass} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Village, town or area" />
      </Field>
      <Field label="State">
        <select className={inputClass} value={state} onChange={(e) => { setState(e.target.value); setDistrict(""); }} disabled={!list}>
          <option value="">{list ? "Choose your state" : "Loading"}</option>
          {states.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </Field>
      <Field label="District" hint="Every place in India is in a district. You'll play on its leaderboard.">
        <select className={inputClass} value={district} onChange={(e) => setDistrict(e.target.value)} disabled={!state}>
          <option value="">Choose your district</option>
          {dists.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </Field>
      <PrimaryButton type="submit" disabled={!ready || busy}>{busy ? "Saving" : cta}</PrimaryButton>
      <GhostButton type="button" onClick={onBack}>Back to search</GhostButton>
    </form>
  );
}
