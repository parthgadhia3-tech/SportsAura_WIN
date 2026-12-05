import { searchPlaces } from "@/lib/places";

/** Search every place in India for the home picker. Public: no player data involved. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const results = searchPlaces(q, 12);
  return Response.json(
    { results },
    { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" } },
  );
}
