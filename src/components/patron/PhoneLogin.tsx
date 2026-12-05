"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { ErrorNote, Field, GhostButton, PrimaryButton, inputClass } from "./ui";
import { LegalLinks } from "@/components/LegalLinks";

const GOOGLE = process.env.NEXT_PUBLIC_GOOGLE_LOGIN === "on";

export function PhoneLogin({ heading, intro, home, onChangeHome }: { heading?: string; intro?: string; home?: string; onChangeHome?: () => void }) {
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cooldown, setCooldown] = useState(0);

  const e164 = `+91${phone}`;
  const validPhone = /^[6-9]\d{9}$/.test(phone);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function sendCode() {
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.signInWithOtp({ phone: e164 });
    setBusy(false);
    if (error) {
      // SMS provider problems are ours, not the player's: keep the message plain.
      return setError(/provider|sms|twilio/i.test(error.message) ? "We couldn't send the code right now. Please try again in a few minutes." : error.message);
    }
    setSent(true);
    setCooldown(30);
  }

  async function google() {
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.href },
    });
    if (error) {
      setBusy(false);
      setError("Google sign-in isn't available right now. Use your mobile number instead.");
    }
  }

  async function verify() {
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.verifyOtp({ phone: e164, token: otp, type: "sms" });
    setBusy(false);
    if (error) setError("That code didn't work. Check the SMS and try again.");
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-end gap-8 px-6 pb-10 pt-16">
      <div>
        <h1 className="mt-1 font-display text-5xl font-bold leading-[0.95]">
          {heading ?? "Call the next play."}
        </h1>
        <p className="mt-4 text-[17px] text-ink/75">
          {intro ?? "Free live predictions during the match, from anywhere. 10 points for every right call. Play with your friends' group or against everyone."}
        </p>
        {home && (
          <p className="mt-4 flex flex-wrap items-center gap-x-2 rounded-xl bg-surface/60 px-4 py-2.5 text-[15px]">
            <span className="text-ink/60">Playing from</span>
            <span className="font-semibold">{home}</span>
            {onChangeHome && (
              <button type="button" className="ml-auto font-semibold text-brand underline" onClick={onChangeHome}>
                Change
              </button>
            )}
          </p>
        )}
      </div>

      {GOOGLE && !sent && (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={google}
            className="flex min-h-14 items-center justify-center gap-3 rounded-2xl bg-white px-5 text-lg font-semibold text-[#1f1f1f] disabled:opacity-60"
          >
            <svg aria-hidden viewBox="0 0 48 48" className="size-6">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            Continue with Google
          </button>
          <p className="text-center text-sm text-ink/60">or use your mobile number</p>
        </div>
      )}

      {!sent ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (validPhone) sendCode();
          }}
        >
          <Field label="Mobile number" hint="We'll text you a 6-digit code. No password needed.">
            <div className="flex items-stretch gap-2">
              <span className="flex items-center rounded-xl bg-black/25 px-4 text-lg text-ink/70">+91</span>
              <input
                className={inputClass}
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="98765 43210"
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <PrimaryButton type="submit" disabled={!validPhone || busy}>
            {busy ? "Sending code" : "Send code"}
          </PrimaryButton>
        </form>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (otp.length === 6) verify();
          }}
        >
          <Field label={`Code sent to +91 ${phone}`}>
            <input
              className={`${inputClass} tabular text-center font-display text-3xl tracking-[0.5em]`}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
            />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <PrimaryButton type="submit" disabled={otp.length !== 6 || busy}>
            {busy ? "Checking" : "Verify and continue"}
          </PrimaryButton>
          <div className="flex gap-3">
            <GhostButton type="button" onClick={() => { setSent(false); setOtp(""); }}>
              Change number
            </GhostButton>
            <GhostButton type="button" disabled={cooldown > 0 || busy} onClick={sendCode}>
              {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
            </GhostButton>
          </div>
        </form>
      )}
      <LegalLinks />
    </div>
  );
}
