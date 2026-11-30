import { Suspense } from "react";
import type { Metadata } from "next";
import { VenueDemo } from "@/components/demo/VenueDemo";

export const metadata: Metadata = {
  title: "SportsAura demo",
  description: "Try a match night on SportsAura. Sample match, no sign-up.",
  robots: { index: false, follow: false },
};

/** Public demo for venues: no login, no database, sample data only. */
export default function DemoPage() {
  return (
    <Suspense fallback={<main className="brand-canvas min-h-dvh" />}>
      <VenueDemo />
    </Suspense>
  );
}
