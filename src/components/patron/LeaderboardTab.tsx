"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { Match } from "@/lib/types";
import { Spinner } from "./ui";
import { GroupsPanel, useMyGroups } from "./Groups";

type Scope = "match" | "series";
type Level = "india" | "state" | "city" | "cities" | "states";
type Row = { rank: number; display_name: string; home?: string | null; points: number; correct?: number; matches?: number; is_me: boolean };
type AreaRow = { rank: number; area: string; state: string | null; players: number; score: number; is_mine: boolean };
type Home = { place: string; district: string; board: string; state: string };
type MyRank = { level: "india" | "state" | "city"; area: string; rank: number; players: number };

/** Leaderboard for this match or the whole series, for everyone or one of your groups. */
export function LeaderboardTab({ match, seriesName }: { match: Match; seriesName: string | null }) {
  const [scope, setScope] = useState<Scope>("match");
  const [group, setGroup] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>("city");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [areas, setAreas] = useState<AreaRow[] | null>(null);
  const [home, setHome] = useState<Home | null | undefined>(undefined);
  const [mine, setMine] = useState<MyRank[]>([]);
  const { groups, reload } = useMyGroups();
  const hasSeries = Boolean(match.series_id);

  useEffect(() => {
    supabase()
      .rpc("my_home")
      .then(({ data }) => {
        const h = ((data as Home[]) ?? [])[0] ?? null;
        setHome(h);
        if (!h) setLevel("india");
      });
  }, []);

  const load = useCallback(async () => {
    const sb = supabase();
    const series = scope === "series" && match.series_id ? match.series_id : null;
    if (group) {
      const { data } = series
        ? await sb.rpc("series_leaderboard", { p_series_id: series, p_group: group, p_limit: 50 })
        : await sb.rpc("match_leaderboard", { p_match_id: match.id, p_group: group, p_limit: 50 });
      setRows((data as Row[]) ?? []);
      return;
    }
    const [{ data: r }, { data: m }] = await Promise.all([
      level === "cities" || level === "states"
        ? sb.rpc("area_ranking", { p_match_id: match.id, p_series_id: series, p_level: level === "cities" ? "city" : "state", p_limit: 30 })
        : sb.rpc("area_leaderboard", { p_match_id: match.id, p_series_id: series, p_level: level, p_limit: 50 }),
      sb.rpc("my_area_ranks", { p_match_id: match.id, p_series_id: series }),
    ]);
    if (level === "cities" || level === "states") setAreas((r as AreaRow[]) ?? []);
    else setRows((r as Row[]) ?? []);
    setMine((m as MyRank[]) ?? []);
  }, [scope, group, level, match.id, match.series_id]);

  useEffect(() => {
    setRows(null);
    setAreas(null);
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  const groupName = groups?.find((g) => g.id === group)?.name;

  return (
    <div className="flex flex-col gap-5 px-5 pb-6 pt-3">
      {hasSeries && (
        <div className="grid grid-cols-2 rounded-xl bg-black/25 p-1" role="tablist" aria-label="Leaderboard for">
          {(
            [
              ["match", "This match"],
              ["series", "Whole series"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={scope === k}
              onClick={() => setScope(k)}
              className={`rounded-lg py-2.5 font-semibold ${scope === k ? "bg-brand text-on-brand" : "text-ink/70"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {mine.length > 0 && !group && (
        <div className="grid grid-cols-3 gap-2" aria-label="Your rank">
          {mine.map((m) => (
            <div key={m.level} className="rounded-2xl bg-surface/70 px-3 py-2.5 text-center">
              <p className="truncate text-xs font-semibold uppercase tracking-wide text-ink/60">{m.area}</p>
              <p className="tabular font-display text-2xl font-bold">#{m.rank.toLocaleString("en-IN")}</p>
              <p className="text-xs text-ink/60">of {m.players.toLocaleString("en-IN")}</p>
            </div>
          ))}
        </div>
      )}

      <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1" aria-label="Show">
        {(
          [
            ...(home ? ([["city", home.board], ["state", home.state]] as const) : []),
            ["india", "India"],
            ["cities", "Top cities"],
            ["states", "Top states"],
          ] as [Level, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => { setGroup(null); setLevel(k); }}
            aria-pressed={!group && level === k}
            className={`shrink-0 rounded-full border-2 px-4 py-1.5 text-[15px] font-semibold ${!group && level === k ? "border-brand bg-brand text-on-brand" : "border-ink/20 text-ink/80"}`}
          >
            {label}
          </button>
        ))}
        {(groups ?? []).map((g) => (
          <button
            key={g.id}
            onClick={() => setGroup(g.id)}
            aria-pressed={group === g.id}
            className={`shrink-0 rounded-full border-2 px-4 py-1.5 text-[15px] font-semibold ${group === g.id ? "border-brand bg-brand text-on-brand" : "border-ink/20 text-ink/80"}`}
          >
            {g.name}
          </button>
        ))}
      </div>

      <p className="-mb-2 text-sm text-ink/60">
        {scope === "series" && seriesName ? seriesName : match.title}
        {groupName
          ? ` · ${groupName}`
          : level === "city" && home
            ? ` · players from ${home.board}`
            : level === "state" && home
              ? ` · players from ${home.state}`
              : level === "cities"
                ? " · cities ranked by their top 10 players (3+ players to qualify)"
                : level === "states"
                  ? " · states ranked by their top 10 players"
                  : " · everyone in India"}
      </p>

      {!group && (level === "cities" || level === "states") ? (
        areas === null ? (
          <Spinner label="Loading" />
        ) : areas.length === 0 ? (
          <p className="rounded-2xl bg-surface/60 px-4 py-10 text-center text-ink/70">No {level === "cities" ? "city" : "state"} has 3 players yet. Invite friends from yours.</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {areas.map((a, i) => (
              <li
                key={`${a.area}-${a.state ?? ""}`}
                className={`flex items-center gap-4 rounded-2xl px-4 py-3 ${a.is_mine ? "bg-brand text-on-brand" : "bg-surface/70"} ${a.is_mine && i > 0 && areas[i - 1].rank + 1 < a.rank ? "mt-4" : ""}`}
              >
                <span className="tabular w-9 font-display text-2xl font-bold">{a.rank}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg font-semibold">{a.area}{a.is_mine && " (yours)"}</span>
                  <span className="block truncate text-sm opacity-70">{a.state ? `${a.state} · ` : ""}{a.players} {a.players === 1 ? "player" : "players"}</span>
                </span>
                <span className="tabular font-display text-2xl font-bold">{a.score}</span>
              </li>
            ))}
          </ol>
        )
      ) : rows === null ? (
        <Spinner label="Loading leaderboard" />
      ) : rows.length === 0 ? (
        <p className="rounded-2xl bg-surface/60 px-4 py-10 text-center text-ink/70">
          {group ? "Nobody from this group has played yet. Invite them below." : "No scores yet. Answer the first question to get on the board."}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((r, i) => (
            <li
              key={`${r.rank}-${r.display_name}-${i}`}
              className={`flex items-center gap-4 rounded-2xl px-4 py-3 ${r.is_me ? "bg-brand text-on-brand" : "bg-surface/70"} ${
                r.is_me && i > 0 && rows[i - 1].rank + 1 < r.rank ? "mt-4" : ""
              }`}
            >
              <span className="tabular w-9 font-display text-2xl font-bold">{r.rank}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-lg font-semibold">
                  {r.display_name}
                  {r.is_me && " (you)"}
                </span>
                <span className="block truncate text-sm opacity-70">
                  {scope === "series" ? `${r.matches} ${r.matches === 1 ? "match" : "matches"}` : `${r.correct} right`}
                  {r.home && !group ? ` · ${r.home}` : ""}
                </span>
              </span>
              <span className="tabular font-display text-2xl font-bold">{r.points}</span>
            </li>
          ))}
        </ol>
      )}

      {groups && <GroupsPanel groups={groups} onChanged={reload} onOpen={setGroup} />}
    </div>
  );
}
