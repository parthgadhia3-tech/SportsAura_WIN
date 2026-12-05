import "server-only";
import { PLACES_RAW } from "@/data/places-data";
import { DISTRICTS, type District } from "@/data/districts";

export type PlaceHit = { name: string; district_id: number; district: string; board: string; state: string; label: string };

type Entry = { name: string; key: string; d: number; r: number };

let entries: Entry[] | null = null;
const byId = new Map<number, District>(DISTRICTS.map((d) => [d.id, d]));
const districtKey = new Map<number, string>();

export const normPlace = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

function load(): Entry[] {
  if (entries) return entries;
  entries = PLACES_RAW.split("\n").map((line) => {
    const [name, d, r] = line.split("|");
    return { name, key: normPlace(name), d: Number(d), r: Number(r) };
  });
  for (const d of DISTRICTS) districtKey.set(d.id, normPlace(`${d.name} ${d.board} ${d.state}`));
  return entries;
}

/** Find places by name: exact, then starts with, then a word starts with, then contains. */
export function searchPlaces(q: string, limit = 12): PlaceHit[] {
  const nq = normPlace(q).slice(0, 60);
  if (nq.length < 2) return [];
  const list = load();
  const words = nq.split(" ");
  const first = words[0];
  const rest = words.slice(1).join(" ");
  const hits: { e: Entry; s: number }[] = [];
  for (const e of list) {
    let s = -1;
    if (e.key === nq) s = 0;
    else if (e.key.startsWith(nq)) s = 1;
    else if (e.key.includes(` ${nq}`)) s = 2;
    else if (nq.length >= 4 && e.key.includes(nq)) s = 3;
    // "andheri mumbai": the place starts with the first word, the district matches the rest.
    else if (rest && (e.key === first || e.key.startsWith(first)) && (districtKey.get(e.d) ?? "").includes(rest)) s = 1;
    if (s >= 0) hits.push({ e, s });
  }
  hits.sort((a, b) => a.s - b.s || a.e.r - b.e.r || a.e.name.length - b.e.name.length || a.e.name.localeCompare(b.e.name));
  const out: PlaceHit[] = [];
  const seen = new Set<string>();
  for (const { e } of hits) {
    const d = byId.get(e.d);
    if (!d) continue;
    const k = `${e.key}|${e.d}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const label = e.r === -1 || e.key === normPlace(d.name) ? `${d.name}, ${d.state}` : `${e.name}, ${d.name}, ${d.state}`;
    out.push({ name: e.name, district_id: d.id, district: d.name, board: d.board, state: d.state, label });
    if (out.length >= limit) break;
  }
  return out;
}
