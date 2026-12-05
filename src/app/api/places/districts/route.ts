import { DISTRICTS } from "@/data/districts";

/** Every district in India, for "My place isn't listed". Same ids as the database. */
export async function GET() {
  return Response.json(
    { districts: [...DISTRICTS].sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name)) },
    { headers: { "Cache-Control": "public, max-age=86400, s-maxage=604800" } },
  );
}
