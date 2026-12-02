import type Stripe from "stripe";
import { fetchWindow, writeRaw } from "./_params";

// How the merchant actually takes payments, read from their account instead of
// asked in chat. A finance lead cannot reliably answer "Payment Links or Hosted
// Checkout or Elements?" — but the account knows.
//
// ui_mode separates hosted from embedded. A session with payment_link set came
// from a Payment Link. The counts below feed the requirement checks in
// compute/stripe-setup.ts: billing_address_collection, invoice_creation on
// one-off sessions, and one-off Payment Links.
// npx tsx src/run.ts actions/fetch-checkout-config.ts [--from=YYYY-MM-DD] [--to=YYYY-MM-DD]
export default async function fetchCheckoutConfig(
  stripe: Stripe,
  params: Record<string, string>
) {
  const { from, to, created } = fetchWindow(params);

  const modes: Record<string, number> = {};
  const uiModes: Record<string, number> = {};
  const addressCollection: Record<string, number> = {};
  let sessions = 0;
  let fromPaymentLink = 0;
  let paymentLinkOneOff = 0;
  let withInvoiceCreation = 0;
  let lastNotRequired: string | null = null;
  let lastInvoiceCreation: string | null = null;
  // The PaymentIntents that a Checkout Session created. A charge whose
  // PaymentIntent is in this list did not come from a bare PaymentIntent.
  const paymentIntents: string[] = [];
  try {
    for await (const s of stripe.checkout.sessions.list({ limit: 100, created })) {
      sessions += 1;
      const at = new Date(s.created * 1000).toISOString();
      const mode = s.mode ?? "unknown";
      modes[mode] = (modes[mode] ?? 0) + 1;
      const ui = s.ui_mode ?? "hosted";
      uiModes[ui] = (uiModes[ui] ?? 0) + 1;
      const bac = s.billing_address_collection ?? "auto";
      addressCollection[bac] = (addressCollection[bac] ?? 0) + 1;
      if (bac !== "required" && (lastNotRequired === null || at > lastNotRequired))
        lastNotRequired = at;
      if (s.payment_link) {
        fromPaymentLink += 1;
        if (mode === "payment") paymentLinkOneOff += 1;
      }
      if (mode === "payment" && s.invoice_creation?.enabled === true) {
        withInvoiceCreation += 1;
        if (lastInvoiceCreation === null || at > lastInvoiceCreation)
          lastInvoiceCreation = at;
      }
      const pi =
        typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id;
      if (pi) paymentIntents.push(pi);
    }
  } catch {
    // Checkout scope not granted — report as unreadable, never as zero.
    const path = writeRaw("checkout-config.json", {
      window: { from: from.toISOString(), to: to.toISOString() },
      readable: false,
      note: "The restricted key has no Checkout read scope, so the integration type could not be detected from the account.",
    });
    return { readable: false, written_to: path };
  }

  // Active Payment Links: how many, how many do not require the billing
  // address, and how many sell a one-off price (not supported yet).
  let paymentLinks: {
    active: number;
    without_required_address: number;
    with_one_off_price: number;
  } | null = { active: 0, without_required_address: 0, with_one_off_price: 0 };
  try {
    for await (const link of stripe.paymentLinks.list({ limit: 100, active: true })) {
      paymentLinks.active += 1;
      if (link.billing_address_collection !== "required")
        paymentLinks.without_required_address += 1;
      for await (const item of stripe.paymentLinks.listLineItems(link.id, { limit: 100 })) {
        if (item.price?.type === "one_time") {
          paymentLinks.with_one_off_price += 1;
          break;
        }
      }
    }
  } catch {
    paymentLinks = null;
  }

  const path = writeRaw("checkout-config.json", {
    window: { from: from.toISOString(), to: to.toISOString() },
    readable: true,
    checkout_sessions: sessions,
    sessions_by_mode: modes,
    sessions_by_ui_mode: uiModes,
    sessions_by_billing_address_collection: addressCollection,
    latest_session_without_required_address: lastNotRequired,
    sessions_from_payment_link: fromPaymentLink,
    sessions_from_one_off_payment_link: paymentLinkOneOff,
    sessions_with_invoice_creation: withInvoiceCreation,
    latest_session_with_invoice_creation: lastInvoiceCreation,
    payment_links_defined: paymentLinks?.active ?? null,
    payment_links: paymentLinks,
    session_payment_intents: paymentIntents,
  });
  return {
    checkout_sessions: sessions,
    sessions_from_payment_link: fromPaymentLink,
    payment_links_defined: paymentLinks?.active ?? null,
    written_to: path,
  };
}
