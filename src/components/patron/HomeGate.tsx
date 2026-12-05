"use client";

import { useEffect, useRef, useState } from "react";
import type { Profile } from "@/lib/types";
import { PhoneLogin } from "./PhoneLogin";
import { PlacePicker, saveHome, storeHome, storedHome, type HomePick } from "./PlacePicker";
import { Spinner } from "./ui";

/** Not signed in: pick your place first, then sign in. */
export function SignIn({ heading, intro }: { heading?: string; intro?: string }) {
  const [home, setHome] = useState<HomePick | null | undefined>(undefined);
  useEffect(() => setHome(storedHome()), []);

  if (home === undefined) return <Spinner label="Opening" />;
  if (!home)
    return (
      <PlacePicker
        step="Step 1 of 2"
        onPick={(h) => {
          storeHome(h);
          setHome(h);
        }}
      />
    );
  return (
    <PhoneLogin
      heading={heading}
      intro={intro}
      home={home.label}
      onChangeHome={() => {
        storeHome(null);
        setHome(null);
      }}
    />
  );
}

/** Signed in with a profile but no home yet: save the one picked before sign-in, or ask. */
export function HomeRequired({ onDone }: { profile: Profile; onDone: (districtId: number) => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  useEffect(() => {
    const h = storedHome();
    if (!h) return setAsking(true);
    saveHome(h).then((err) => {
      if (err) {
        setNote(err);
        setAsking(true);
      } else {
        storeHome(null);
        done.current(h.district_id);
      }
    });
  }, []);

  if (!asking) return <Spinner label="Saving your city" />;
  return (
    <>
      {note && <p className="mx-auto max-w-md px-6 pt-6 text-red-300">{note}</p>}
      <PlacePicker
        heading="Where are you playing from?"
        intro="New: city and state leaderboards. Pick your city, town or village to see where you rank near you."
        onPick={async (h) => {
          const err = await saveHome(h);
          if (err) throw new Error(err);
          storeHome(null);
          onDone(h.district_id);
        }}
      />
    </>
  );
}
