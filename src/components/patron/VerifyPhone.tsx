"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import { ErrorNote, Field, GhostButton, PrimaryButton, inputClass } from "./ui";

export const COUPONS_CHANGED = "sa:coupons-changed";

/**
 * Bottom sheet: verify your mobile number to unlock winnings. Adds the number
 * to the account you signed in with (e.g. Google). Once verified, every
 * coupon opens, now and later.
 */
export function VerifyPhoneSheet({ onClose, onVerified }: { onClose: () => void; onVerified?: () => void }) {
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function send() {
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.updateUser({ phone: e164 });
    setBusy(false);
    if (error) {
      if (/already|registered|exists/i.test(error.message))
        return setError("This number already has a SportsAura account. Sign out, then sign in with this number to see its winnings.");
      return setError(/provider|sms|twilio|hook/i.test(error.message) ? "We couldn't send the code right now. Please try again in a few minutes." : error.message);
    }
    setSent(true);
    setCooldown(30);
  }

  async function verify() {
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.verifyOtp({ phone: e164, token: otp, type: "phone_change" });
    setBusy(false);
    if (error) return setError("That code didn't work. Check the SMS and try again.");
    window.dispatchEvent(new Event(COUPONS_CHANGED));
    onVerified?.();
    onClose();
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60" role="dialog" aria-modal="true" aria-labelledby="verify-title" onClick={onClose}>
      <div className="brand-canvas w-full max-w-md rounded-t-3xl px-6 pb-8 pt-6" onClick={(e) => e.stopPropagation()}>
        <h2 id="verify-title" className="font-display text-3xl font-bold">Unlock your winnings</h2>
        <p className="mt-2 text-[17px] text-ink/75">
          Verify your mobile number once. After that, every coupon and prize you win opens straight away.
        </p>
        {!sent ? (
          <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (validPhone) send(); }}>
            <Field label="Mobile number" hint="We'll text you a 6-digit code.">
              <div className="flex items-stretch gap-2">
                <span className="flex items-center rounded-xl bg-black/25 px-4 text-lg text-ink/70">+91</span>
                <input className={inputClass} inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" maxLength={10} autoFocus value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} />
              </div>
            </Field>
            <ErrorNote>{error}</ErrorNote>
            <PrimaryButton type="submit" disabled={!validPhone || busy}>{busy ? "Sending code" : "Send code"}</PrimaryButton>
            <GhostButton type="button" onClick={onClose}>Not now</GhostButton>
          </form>
        ) : (
          <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (otp.length === 6) verify(); }}>
            <Field label={`Code sent to +91 ${phone}`}>
              <input className={`${inputClass} tabular text-center font-display text-3xl tracking-[0.5em]`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} />
            </Field>
            <ErrorNote>{error}</ErrorNote>
            <PrimaryButton type="submit" disabled={otp.length !== 6 || busy}>{busy ? "Checking" : "Verify and unlock"}</PrimaryButton>
            <div className="flex gap-3">
              <GhostButton type="button" onClick={() => { setSent(false); setOtp(""); }}>Change number</GhostButton>
              <GhostButton type="button" disabled={cooldown > 0 || busy} onClick={send}>{cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}</GhostButton>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
