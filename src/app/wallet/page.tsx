import { redirect } from "next/navigation";

// Old link: coupons now live at /rewards.
export default function WalletPage() {
  redirect("/rewards");
}
