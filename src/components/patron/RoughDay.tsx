"use client";

import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { linesFor } from "@/lib/roughDay";

/**
 * "Rough day?" button. Shows an upbeat sport-themed line.
 * Nothing is asked and nothing is saved: lines are picked in the browser.
 */
export function RoughDay({ sport, className = "" }: { sport?: string | null; className?: string }) {
  const lines = linesFor(sport);
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState("");
  // A shuffled deck so nobody sees the same line twice in a session.
  const deck = useRef<number[]>([]);

  function draw() {
    if (!deck.current.length) {
      deck.current = lines.map((_, i) => i).sort(() => Math.random() - 0.5);
    }
    setLine(lines[deck.current.pop()!]);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          draw();
          setOpen(true);
        }}
        className={`mx-auto block rounded-full px-4 py-2 text-[15px] font-semibold text-ink/65 underline decoration-ink/25 underline-offset-4 hover:text-ink ${className}`}
      >
        Rough day? Tap for a pick-me-up
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="A pick-me-up"
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 40, opacity: 0 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md rounded-3xl bg-gradient-to-br from-[#ffb020] to-[#ff8a00] p-6 text-[#0a0a0a] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] opacity-70">From the dressing room</p>
              <AnimatePresence mode="wait">
                <motion.p
                  key={line}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2 }}
                  className="mt-3 min-h-24 font-display text-[1.75rem] font-extrabold leading-tight"
                  aria-live="polite"
                >
                  {line}
                </motion.p>
              </AnimatePresence>
              <div className="mt-6 grid grid-cols-2 gap-3">
                <button type="button" onClick={draw} className="min-h-12 rounded-2xl bg-black/85 font-semibold text-white">
                  Another one
                </button>
                <button type="button" onClick={() => setOpen(false)} className="min-h-12 rounded-2xl border-2 border-black/70 font-semibold">
                  Back to the game
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
