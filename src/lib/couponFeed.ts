/**
 * Affiliate coupon feed (Admitad "Coupons and promo codes" export).
 * Pure functions: parse the CSV, check every row, and turn the good ones
 * into coupon bucket rows. Used by the server sync and the CMS preview.
 */

export type PayoutModel = "CPS" | "CPA" | "CPL" | "CPI" | "CPC" | "CPM" | "Fixed" | "Unknown";
export const PAYOUT_MODELS: { key: PayoutModel; label: string; help: string }[] = [
  { key: "CPS", label: "CPS", help: "Cost per sale. Paid a % or fixed amount when the player buys." },
  { key: "CPA", label: "CPA", help: "Cost per action. Paid for a set action, e.g. first order or sign-up with a purchase." },
  { key: "CPL", label: "CPL", help: "Cost per lead. Paid when the player signs up or fills a form, no purchase needed." },
  { key: "CPI", label: "CPI / CPD", help: "Cost per install (download). Paid when the player installs the app." },
  { key: "CPC", label: "CPC", help: "Cost per click. Paid for each tap on the link. Rare for coupons." },
  { key: "CPM", label: "CPM", help: "Paid per 1,000 views. Rare for coupons." },
  { key: "Fixed", label: "Fixed fee", help: "A flat fee agreed with the brand, not per result." },
  { key: "Unknown", label: "Not set", help: "Not set yet. Check the program page in Admitad and set it here." },
];

export type FeedRow = {
  ext_id: string;
  program_key: string;
  program_name: string;
  payout_model: PayoutModel;
  title: string;
  brand: string;
  headline: string;
  detail: string;
  terms: string;
  logo: string;
  code_mode: "shared" | "none";
  code: string;
  link: string;
  starts_at: string;
  ends_at: string;
  note: string;
};

export type SkipReason =
  | "Expired"
  | "No tracking link (no commission)"
  | "Not tracked by Admitad (no commission)"
  | "Code missing"
  | "Code too long (over 40)"
  | "Brand missing"
  | "Duplicate row"
  | "Bad row";

export type FeedReport = {
  total: number;
  good: FeedRow[];
  skipped: { line: number; brand: string; name: string; reason: SkipReason }[];
  reasons: Partial<Record<SkipReason, number>>;
  format: "admitad" | "unknown";
};

/** CSV with ; or , as separator (picked from the header), quoted fields allowed. */
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

export function isAdmitadExport(text: string): boolean {
  const head = (text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "").toLowerCase();
  return head.includes("advcampaign_id") && head.includes("promocode");
}

const NO_CODE = /^(|-|—|none|null|n\/a|na|not required|no code|no code required|not needed|без промокода)$/i;
const EMPTY_DATE = /^(|none|null|0|-|0000-00-00.*)$/i;

/** "2026-12-31 23:59:59", "2026-12-31", "31.12.2026" or ISO. Times without a zone are read as India time. */
export function parseFeedDate(v: string, endOfDay = false): Date | null {
  const s = v.trim();
  if (EMPTY_DATE.test(s)) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) {
    const d = s.match(/^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (d) m = [d[0], d[3], d[2], d[1], d[4], d[5], d[6]] as unknown as RegExpMatchArray;
  }
  if (!m) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t);
  }
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(s);
  if (hasZone) return new Date(s.replace(" ", "T"));
  const time = m[4] ? `${m[4]}:${m[5]}:${m[6] ?? "00"}` : endOfDay ? "23:59:59" : "00:00:00";
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${time}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Myntra [CPS] IN" -> { brand: "Myntra", model: "CPS" } */
export function splitProgramName(name: string): { brand: string; model: PayoutModel } {
  const tags = [...name.matchAll(/\[([^\]]+)\]|\(([^)]+)\)/g)].map((x) => (x[1] ?? x[2] ?? "").toUpperCase());
  let model: PayoutModel = "Unknown";
  for (const t of tags) {
    if (/\bCP(S|O)\b|REVSHARE|REV SHARE/.test(t)) { model = "CPS"; break; }
    if (/\bCPA\b/.test(t)) { model = "CPA"; break; }
    if (/\bCPL\b|\bCPR\b/.test(t)) { model = "CPL"; break; }
    if (/\bCP(I|D)\b|INSTALL/.test(t)) { model = "CPI"; break; }
    if (/\bCPC\b/.test(t)) { model = "CPC"; break; }
    if (/\bCPM\b/.test(t)) { model = "CPM"; break; }
  }
  const brand = name
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s*[-–|]?\s*\b(IN|INDIA|WW|GLOBAL|APP|ANDROID|IOS)\b\s*$/i, "")
    .replace(/\s*[-–|]?\s*\b(IN|INDIA|WW)\b\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return { brand, model };
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const plain = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const truthy = (v: string | undefined) => /^(1|true|yes|y)$/i.test((v ?? "").trim());
const falsy = (v: string | undefined) => /^(0|false|no|n)$/i.test((v ?? "").trim());

/** "10%", "500 INR", "Up to 70%" -> "10% OFF", "₹500 OFF", "UP TO 70% OFF" */
export function headlineFrom(discount: string, name: string): { headline: string; fromName: boolean } {
  const fix = (x: string) =>
    x.replace(/\b(INR|Rs\.?|rupees)\s*(\d[\d,]*)/gi, "₹$2").replace(/(\d[\d,]*)\s*(INR|Rs\.?|rupees)\b/gi, "₹$1").replace(/\s+/g, " ").trim();
  const d = fix(plain(discount));
  if (d && /\d/.test(d)) {
    const h = /off|free|cashback|flat/i.test(d) ? d : `${d} OFF`;
    return { headline: cut(h.toUpperCase(), 40), fromName: false };
  }
  const n = fix(plain(name));
  const m = n.match(/(up to\s+)?(flat\s+)?(\d{1,2}%|₹\s?\d[\d,]*)\s*(off|cashback)?/i);
  if (m) return { headline: cut(`${m[1] ? "UP TO " : m[2] ? "FLAT " : ""}${m[3].replace(/\s/g, "")} ${(m[4] ?? "OFF").toUpperCase()}`, 40), fromName: false };
  if (/free\s+(delivery|shipping)/i.test(n)) return { headline: "FREE DELIVERY", fromName: false };
  return { headline: cut(n, 40), fromName: true };
}

export function checkAdmitadCsv(text: string, now = new Date()): FeedReport {
  const all = parseDelimited(text.trim());
  const report: FeedReport = { total: 0, good: [], skipped: [], reasons: {}, format: isAdmitadExport(text) ? "admitad" : "unknown" };
  if (all.length < 1 || report.format !== "admitad") return report;
  const head = all[0].map((h) => h.trim().toLowerCase());
  const col = (r: string[], k: string) => {
    const i = head.indexOf(k);
    return i >= 0 ? (r[i] ?? "").trim() : "";
  };
  const seen = new Set<string>();
  const skip = (line: number, brand: string, name: string, reason: SkipReason) => {
    report.skipped.push({ line, brand, name, reason });
    report.reasons[reason] = (report.reasons[reason] ?? 0) + 1;
  };

  all.slice(1).forEach((r, i) => {
    const line = i + 2;
    report.total++;
    const id = col(r, "id");
    const programId = col(r, "advcampaign_id");
    const programName = plain(col(r, "advcampaign_name"));
    const name = plain(col(r, "name"));
    const { brand: rawBrand, model } = splitProgramName(programName);
    const brand = cut(rawBrand || programName, 60);
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id) || !/^[A-Za-z0-9_.-]{1,80}$/.test(programId)) return skip(line, brand, name, "Bad row");
    if (brand.length < 2) return skip(line, brand, name, "Brand missing");
    if (seen.has(id)) return skip(line, brand, name, "Duplicate row");
    seen.add(id);

    const ends = parseFeedDate(col(r, "date_end"), true);
    if (ends && ends <= now) return skip(line, brand, name, "Expired");
    const starts = parseFeedDate(col(r, "date_start"));

    const link = col(r, "gotolink") || col(r, "promolink");
    if (!/^https:\/\/[^\s"'<>]+$/.test(link)) return skip(line, brand, name, "No tracking link (no commission)");
    const hasAff = col(r, "has_affiliate_link");
    const trackCode = col(r, "tracking_promocode");
    if (falsy(hasAff) && !truthy(trackCode)) return skip(line, brand, name, "Not tracked by Admitad (no commission)");

    const codeText = col(r, "promocode");
    const rawCode = codeText.replace(/\s+/g, "");
    const species = col(r, "species").toLowerCase();
    const noCode = NO_CODE.test(codeText.replace(/\s+/g, " ").trim());
    if (noCode && /promo/.test(species)) return skip(line, brand, name, "Code missing");
    if (!noCode && rawCode.length > 40) return skip(line, brand, name, "Code too long (over 40)");

    const { headline, fromName } = headlineFrom(col(r, "discount"), name);
    const notes: string[] = [];
    if (/new/i.test(col(r, "customer_type"))) notes.push("New customers only.");
    if (truthy(col(r, "exclusive"))) notes.push("Exclusive.");
    const terms = cut([...notes, plain(col(r, "description"))].filter(Boolean).join(" "), 400);
    const logo = col(r, "logo").replace(/^http:\/\//i, "https://");

    report.good.push({
      ext_id: id,
      program_key: `admitad:${programId}`,
      program_name: cut(programName || brand, 120),
      payout_model: model,
      title: cut(`${brand} ${headline}`, 80).padEnd(3, "."),
      brand,
      headline: headline.length >= 2 ? headline : "DEAL",
      detail: fromName ? "" : cut(name, 80),
      terms,
      logo: /^https:\/\/[^\s"'()<>]+$/.test(logo) ? logo : "",
      code_mode: noCode ? "none" : "shared",
      code: noCode ? "" : rawCode.toUpperCase(),
      link,
      starts_at: starts && starts > now ? starts.toISOString() : "",
      ends_at: ends ? ends.toISOString() : "",
      note: notes.join(" "),
    });
  });
  // A code of 1 or 2 letters fails the database rule (3 to 40): keep it as a deal with the link.
  report.good = report.good.map((g) => (g.code_mode === "shared" && g.code.length < 3 ? { ...g, code_mode: "none", code: "" } : g));
  return report;
}
