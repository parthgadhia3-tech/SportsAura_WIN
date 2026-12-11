/**
 * Anonymous demo tracking: which venue link was opened and how far the
 * visitor got. A random id per browser tab; no name, no device id.
 * Add &t=0 to a demo link to open it without being counted (for your own checks).
 */
export type DemoEvent =
  | "open" | "start" | "joined" | "q1" | "q2" | "q3" | "board" | "champion" | "venue" | "brand_spaces" | "restart" | "ping";

let visit: string | null = null;
const sent = new Set<string>();

function visitId(): string {
  if (visit) return visit;
  try {
    visit = sessionStorage.getItem("sa_demo_visit");
    if (!visit) {
      visit = crypto.randomUUID();
      sessionStorage.setItem("sa_demo_visit", visit);
    }
  } catch {
    visit = crypto.randomUUID();
  }
  return visit;
}

export function trackDemo(venue: string, ref: string | null, event: DemoEvent) {
  if (typeof window === "undefined") return;
  const p = new URLSearchParams(window.location.search);
  if (p.get("t") === "0") return;
  if (event !== "ping") {
    if (sent.has(event)) return;
    sent.add(event);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return;
  fetch(`${url}/rest/v1/rpc/log_demo_event`, {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      p_visit: visitId(),
      p_venue: venue,
      p_ref: ref,
      p_event: event,
      p_mobile: /Mobi|Android|iPhone/i.test(navigator.userAgent),
    }),
  }).catch(() => {});
}
