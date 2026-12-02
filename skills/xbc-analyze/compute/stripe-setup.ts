// The merchant's Stripe configuration, as facts rather than as a paragraph the
// agent writes from raw files. Also checks the account against what the
// XBorderCo docs say a sale needs (assets/integration.json "requirements"),
// and reports each one as met, not met, or cannot tell.
// Reads:  raw/products-prices.json, raw/subscriptions.json, raw/charges.json,
//         raw/invoices.json (optional), raw/tax-settings.json (optional),
//         raw/checkout-config.json (optional), assets/integration.json
// Writes: computed/stripe-setup.json
//   npx tsx compute/stripe-setup.ts
import {
  convert,
  readAsset,
  readRaw,
  readRawOptional,
  toMajor,
  writeComputed,
  type ChargeRecord,
  type FxRates,
  type InvoiceRecord,
} from "./_shared";

interface Product {
  id: string;
  name: string;
  tax_code: string | null;
}
interface Price {
  id: string;
  product: string | null;
  currency: string;
  interval: string | null;
  tax_behavior: string | null;
}
interface SubscriptionItem {
  unit_amount: number | null;
  currency: string | null;
  interval: string | null;
  interval_count: number | null;
  quantity: number | null;
}
interface Subscription {
  id: string;
  status: string;
  items?: SubscriptionItem[];
}

const rawCharges = readRaw<{
  _meta?: { key_mode?: string; source?: string };
  // Set by the CSV importer: false when the export had no "Invoice ID" column.
  invoice_link_available?: boolean;
  charges: ChargeRecord[];
}>("charges.json");
const fromCsv = rawCharges._meta?.source === "csv_import";
const charges = rawCharges.charges;
const keyMode = rawCharges._meta?.key_mode ?? "unknown";
// Absent on the CSV path — a payments export has no product catalogue. Report
// the catalogue figures as unavailable rather than as zero, and carry on: the
// integration detection and invoice-coverage signals still work from charges.
const catalogueRaw = readRawOptional<{ products: Product[]; prices: Price[] }>(
  "products-prices.json"
);
const products = catalogueRaw?.products ?? [];
const prices = catalogueRaw?.prices ?? [];
const catalogueAvailable = catalogueRaw !== null;
const subscriptions =
  readRawOptional<{ subscriptions: Subscription[] }>("subscriptions.json")
    ?.subscriptions ?? null;
const invoicesRaw = readRawOptional<{
  payment_intents_readable?: boolean;
  invoices: InvoiceRecord[];
}>("invoices.json");
const invoices = invoicesRaw?.invoices ?? null;
const taxSettings = readRawOptional<{
  head_office_country: string | null;
  default_tax_behavior: string | null;
  status: string | null;
}>("tax-settings.json");
const checkout = readRawOptional<{
  readable: boolean;
  checkout_sessions?: number;
  sessions_by_mode?: Record<string, number>;
  sessions_by_ui_mode?: Record<string, number>;
  sessions_from_payment_link?: number;
  sessions_from_one_off_payment_link?: number;
  sessions_with_invoice_creation?: number;
  latest_session_with_invoice_creation?: string | null;
  sessions_by_billing_address_collection?: Record<string, number>;
  latest_session_without_required_address?: string | null;
  payment_links_defined?: number | null;
  payment_links?: {
    active: number;
    without_required_address: number;
    with_one_off_price: number;
  } | null;
  session_payment_intents?: string[];
}>("checkout-config.json");
const integration = readAsset<{
  _meta: { synced: string };
  requirements: Record<string, { rule: string; source: string; change: string }>;
}>("integration.json");
const fx = readAsset<FxRates>("fx-rates.json");

const count = <T>(items: T[], key: (i: T) => string) => {
  const out: Record<string, number> = {};
  for (const i of items) {
    const k = key(i);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
};

// The docs require "a Stripe tax code that XBorderCo accepts" and publish no
// list of accepted codes, so a code is reported as it is, never judged.
const withTaxCode = products.filter((p) => p.tax_code !== null);

const subsByStatus = subscriptions ? count(subscriptions, (s) => s.status) : null;

// Recurring revenue. Only ACTIVE subscriptions count: a trialing subscription
// pays nothing yet and a cancelled one pays nothing ever. Every price is
// normalised to a monthly amount, then converted to USD.
const MONTHS_PER_INTERVAL: Record<string, number> = {
  day: 1 / 30,
  week: 7 / 30,
  month: 1,
  year: 12,
};
let mrrUsd = 0;
let subsCounted = 0;
let itemsSkippedUsage = 0;
let itemsSkippedFx = 0;
for (const s of subscriptions ?? []) {
  if (s.status !== "active") continue;
  subsCounted += 1;
  for (const it of s.items ?? []) {
    const months = MONTHS_PER_INTERVAL[it.interval ?? ""];
    // A null unit_amount is a usage-based or tiered price. Its monthly value
    // depends on usage this analysis never fetched, so it is excluded and counted.
    if (it.unit_amount === null || it.currency === null || months === undefined) {
      itemsSkippedUsage += 1;
      continue;
    }
    const perPeriod =
      toMajor(it.unit_amount, it.currency) * (it.quantity ?? 1);
    const monthly = perPeriod / ((it.interval_count ?? 1) * months);
    const usd = convert(monthly, it.currency, "USD", fx);
    if (usd === null) {
      itemsSkippedFx += 1;
      continue;
    }
    mrrUsd += usd;
  }
}

// Invoice coverage. XBC acts on invoice.created, so a charge that never has an
// invoice is a transaction it would not see. PaymentIntents-direct and the
// legacy Charges API produce exactly this shape.
// Newer Stripe API versions dropped charge.invoice. The invoice's own payments
// list gives the same link through the PaymentIntent, when it was readable.
const invoicePis = invoicesRaw?.payment_intents_readable
  ? new Set((invoices ?? []).flatMap((i) => i.payment_intents ?? []))
  : null;
const hasInvoice = (ch: ChargeRecord) =>
  ch.invoice !== null ||
  (invoicePis !== null && ch.payment_intent != null && invoicePis.has(ch.payment_intent));
const chargesWithInvoice = charges.filter(hasInvoice).length;
const paidInvoices = invoices?.filter((i) => i.status === "paid").length ?? 0;
// If not one charge carries an invoice link but paid invoices exist, the API
// version simply isn't returning the link — that is not evidence of anything.
// On the CSV path the importer says outright whether the column was there.
const invoiceLinkAvailable =
  rawCharges.invoice_link_available ??
  (invoicePis !== null || chargesWithInvoice > 0 || paidInvoices === 0);

// Integration patterns detected from the account. Reported as observations, never
// as a single verdict: an account can legitimately run more than one.
const detected: string[] = [];
if (checkout?.readable) {
  const ui = checkout.sessions_by_ui_mode ?? {};
  if ((checkout.sessions_from_payment_link ?? 0) > (checkout.sessions_from_one_off_payment_link ?? 0))
    detected.push("Payment Links (subscriptions)");
  if (
    (checkout.sessions_from_one_off_payment_link ?? 0) > 0 ||
    (checkout.payment_links?.with_one_off_price ?? 0) > 0
  )
    detected.push("Payment Links (one-off — coming soon)");
  if ((ui.hosted ?? 0) > (checkout.sessions_from_payment_link ?? 0))
    detected.push("Hosted Checkout");
  if ((ui.embedded ?? 0) > 0) detected.push("Embedded (Elements)");
  if ((ui.custom ?? 0) > 0) detected.push("Custom checkout");
  // A CSV export has no ui_mode column. Sessions that did not come from a
  // Payment Link are Checkout of some kind, but hosted and embedded cannot be
  // told apart from an export — say which, rather than picking one.
  if ((ui.unknown ?? 0) > 0)
    detected.push(
      "Stripe Checkout (hosted or embedded — a CSV export cannot tell them apart)"
    );
}
if ((invoices?.length ?? 0) > 0) {
  // billing_reason "manual" is an invoice that code created. A subscription's
  // first invoice ("subscription_create") also comes from Checkout and Payment
  // Links, so it names no integration type.
  const apiCreated = invoices?.filter((i) => i.billing_reason === "manual").length;
  if ((apiCreated ?? 0) > 0)
    detected.push("Invoices created by code (Embedded Checkout or the Invoicing API)");
} else if (fromCsv && invoiceLinkAvailable && chargesWithInvoice > 0) {
  // A payments export carries the invoice id but not why the invoice exists,
  // so the API cannot be named. Say what the data shows and no more.
  detected.push(
    "Invoiced payments (a CSV export cannot tell which flow created the invoice)"
  );
}

const warnings: string[] = [];
if (keyMode === "test") {
  warnings.push(
    "TEST MODE DATA: catalogue and subscription figures come from the test account."
  );
}
if ((checkout?.sessions_with_invoice_creation ?? 0) > 0) {
  warnings.push(
    `${checkout?.sessions_with_invoice_creation} one-off Checkout session(s) ran with invoice_creation on. XBorderCo creates the invoice for a one-off Checkout payment; with invoice_creation on, Stripe creates its own invoice and XBorderCo cannot write its footer on it.`
  );
}
if (checkout && !checkout.readable) {
  warnings.push(
    "The integration type could not be detected from the account: the restricted key has no Checkout read scope. Ask the merchant rather than assuming."
  );
}
if (checkout?.readable && detected.length === 0) {
  warnings.push(
    "No Checkout sessions and no API-created invoices were found in the window, so the integration type could not be detected. Ask the merchant rather than assuming."
  );
}
if (subscriptions === null) {
  warnings.push(
    "Subscriptions were not fetched — subscription figures and recurring revenue are unavailable rather than zero."
  );
}
if (!catalogueAvailable) {
  warnings.push(
    "The product catalogue was not fetched — product, tax-code and pricing figures are unavailable rather than zero. A Stripe payments CSV export does not carry them."
  );
}
if (!invoiceLinkAvailable) {
  warnings.push(
    fromCsv
      ? 'The export has no "Invoice ID" column, so whether each payment came from an invoice is unknown. The integration type is unconfirmed — this is a gap in the export, not evidence of an unsupported setup.'
      : "This Stripe API version does not return the invoice link on charges, so invoice coverage cannot be measured. It is NOT safe to read this as 'no invoices'."
  );
}
if (
  invoiceLinkAvailable &&
  charges.length > 0 &&
  chargesWithInvoice < charges.length
) {
  const pct =
    Math.round(((charges.length - chargesWithInvoice) / charges.length) * 1000) /
    10;
  // A missing invoice link is a SIGNAL, not a verdict. A one-off Hosted
  // Checkout sale has no Stripe invoice until XBorderCo creates one, so this
  // figure alone never means "unsupported". It means: confirm.
  warnings.push(
    `${pct}% of charges in the window carry no invoice id. This alone is a signal to confirm the integration type, not evidence of an unsupported setup: a one-off Hosted Checkout sale has no Stripe invoice until XBorderCo creates one after payment. The requirement check "no bare PaymentIntent" below compares these charges with the Checkout Sessions.`
  );
}

// Requirement checks. Each rule, its docs source and the change to make come
// from assets/integration.json; this file only decides met / not met / cannot
// tell from the account's own data. A rule the data cannot answer is
// "cannot_tell", never "met".
type Status = "met" | "not_met" | "cannot_tell";
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "unknown");
const requirements: {
  id: string;
  rule: string;
  status: Status;
  evidence: string;
  change: string | null;
  source: string;
}[] = [];
const check = (id: string, status: Status, evidence: string) => {
  const r = integration.requirements[id];
  requirements.push({
    id,
    rule: r.rule,
    status,
    evidence,
    change: status === "met" ? null : r.change,
    source: r.source,
  });
};

// 1. billing_address_collection "required" on Checkout and Payment Links.
{
  const bac = checkout?.sessions_by_billing_address_collection;
  const links = checkout?.payment_links;
  if (!checkout?.readable || bac === undefined) {
    check(
      "billing_address_required",
      "cannot_tell",
      fromCsv
        ? "A payments export does not carry the Checkout settings."
        : "The Checkout settings could not be read with this key."
    );
  } else {
    const total = Object.values(bac).reduce((a, b) => a + b, 0);
    const notRequired = total - (bac.required ?? 0);
    const linksBad = links?.without_required_address ?? 0;
    const parts = [
      `${notRequired} of ${total} Checkout Sessions in the window did not require the billing address${
        notRequired > 0 ? ` (the latest on ${day(checkout.latest_session_without_required_address)})` : ""
      }.`,
      links
        ? `${linksBad} of ${links.active} active Payment Links do not require it.`
        : "The Payment Links could not be read.",
    ];
    const status: Status =
      notRequired > 0 || linksBad > 0
        ? "not_met"
        : total === 0 && (links?.active ?? 0) === 0
          ? "cannot_tell"
          : "met";
    check("billing_address_required", status, parts.join(" "));
  }
}

// 2. The full billing address on invoiced customers (invoices from the API,
// Embedded Checkout and subscriptions).
if (invoices !== null && invoices.length === 0) {
  check("full_address_on_invoices", "cannot_tell", "No invoices in the window.");
} else if (invoices === null || invoices.every((i) => i.customer_address_complete === undefined)) {
  check(
    "full_address_on_invoices",
    "cannot_tell",
    fromCsv ? "A payments export does not carry the invoices." : "The invoices were not fetched, or were fetched by an older version of this skill."
  );
} else {
  const incomplete = invoices.filter((i) => i.customer_address_complete === false).length;
  check(
    "full_address_on_invoices",
    incomplete > 0 ? "not_met" : "met",
    `${incomplete} of ${invoices.length} invoices in the window have no full customer address (line 1, city, postal code and country). The state is not checked.`
  );
}

// 3. invoice_creation off on one-off Checkout Sessions.
{
  const oneOff = checkout?.sessions_by_mode?.payment ?? 0;
  const withIc = checkout?.sessions_with_invoice_creation ?? 0;
  if (!checkout?.readable || fromCsv) {
    check(
      "invoice_creation_off",
      "cannot_tell",
      fromCsv
        ? "A payments export does not carry the Checkout settings."
        : "The Checkout settings could not be read with this key."
    );
  } else if (oneOff === 0) {
    check("invoice_creation_off", "cannot_tell", "No one-off Checkout Session in the window.");
  } else {
    check(
      "invoice_creation_off",
      withIc > 0 ? "not_met" : "met",
      `${withIc} of ${oneOff} one-off Checkout Sessions in the window had invoice_creation on${
        withIc > 0 ? ` (the latest on ${day(checkout.latest_session_with_invoice_creation)})` : ""
      }.`
    );
  }
}

// 4. A tax code on each product. The docs publish no list of accepted codes,
// so "every product has a code" is still only "cannot tell".
if (!catalogueAvailable) {
  check("accepted_tax_code", "cannot_tell", "The product catalogue was not fetched.");
} else if (products.length === 0) {
  check("accepted_tax_code", "cannot_tell", "No active products.");
} else {
  const missing = products.length - withTaxCode.length;
  const codes = Object.keys(count(withTaxCode, (p) => p.tax_code ?? "")).sort();
  check(
    "accepted_tax_code",
    missing > 0 ? "not_met" : "cannot_tell",
    missing > 0
      ? `${missing} of ${products.length} active products have no tax code.`
      : `Every active product has a tax code (${codes.join(", ")}). The docs publish no list of accepted codes, so this check cannot confirm that XBorderCo accepts them.`
  );
}

// 5. The default invoice footer. Stripe's API does not return the account's
// default footer, so the latest invoice's footer is the evidence: the first
// invoice of a subscription takes the default footer.
if (invoices !== null && invoices.length === 0) {
  check("default_invoice_footer", "cannot_tell", "No invoices in the window.");
} else if (invoices === null || invoices.every((i) => i.footer === undefined)) {
  check(
    "default_invoice_footer",
    "cannot_tell",
    fromCsv ? "A payments export does not carry the invoices." : "The invoices were not fetched, or were fetched by an older version of this skill. The Stripe API does not return the account's default footer."
  );
} else {
  const sorted = [...invoices].sort((a, b) => b.created.localeCompare(a.created));
  const latest =
    sorted.find((i) => i.billing_reason === "subscription_create") ?? sorted[0]!;
  {
    const ok = /XBORDERCO/i.test(latest.footer ?? "");
    check(
      "default_invoice_footer",
      ok ? "met" : "not_met",
      `The latest ${
        latest.billing_reason === "subscription_create" ? "first subscription invoice" : "invoice"
      } (${day(latest.created)}) ${ok ? "carries" : "does not carry"} the XBorderCo footer. The Stripe API does not return the default footer itself, so this reads it from that invoice.`
    );
  }
}

// 6. No bare PaymentIntent: every charge came from an invoice or a Checkout
// Session (a Payment Link sale is a Checkout Session).
{
  const sessionPis = new Set(checkout?.session_payment_intents ?? []);
  const linkKnown = fromCsv
    ? invoiceLinkAvailable
    : invoiceLinkAvailable && invoicePis !== null;
  if (!checkout?.readable || !linkKnown || (!fromCsv && checkout.session_payment_intents === undefined)) {
    check(
      "no_bare_payment_intent",
      "cannot_tell",
      "The data does not link each charge to an invoice and to a Checkout Session."
    );
  } else if (charges.length === 0) {
    check("no_bare_payment_intent", "cannot_tell", "No charges in the window.");
  } else {
    const bare = charges.filter(
      (ch) =>
        !hasInvoice(ch) &&
        !(fromCsv
          ? ch.from_checkout === true
          : ch.payment_intent != null && sessionPis.has(ch.payment_intent))
    ).length;
    check(
      "no_bare_payment_intent",
      bare > 0 ? "not_met" : "met",
      `${bare} of ${charges.length} charges in the window came from neither an invoice nor a Checkout Session.`
    );
  }
}

// 7. No one-off Payment Link (coming soon).
{
  const links = checkout?.payment_links;
  const oneOffSessions = checkout?.sessions_from_one_off_payment_link;
  if (fromCsv) {
    check(
      "no_one_off_payment_link",
      "cannot_tell",
      "A payments export does not say whether a Payment Link sale was one-off or a subscription."
    );
  } else if (!checkout?.readable || (links == null && oneOffSessions === undefined)) {
    check("no_one_off_payment_link", "cannot_tell", "The Payment Links could not be read.");
  } else {
    const bad = links?.with_one_off_price ?? 0;
    const sold = oneOffSessions ?? 0;
    check(
      "no_one_off_payment_link",
      bad > 0 || sold > 0 ? "not_met" : links == null ? "cannot_tell" : "met",
      `${links ? `${bad} of ${links.active} active Payment Links sell a one-off price` : "The active Payment Links could not be read"}. ${sold} one-off sale(s) in the window came through a Payment Link.`
    );
  }
}

const path = writeComputed("stripe-setup.json", {
  status: "ok",
  key_mode: keyMode,
  tax_settings: {
    head_office_country: taxSettings?.head_office_country ?? null,
    stripe_tax_status: taxSettings?.status ?? null,
    default_tax_behavior: taxSettings?.default_tax_behavior ?? null,
  },
  catalogue: catalogueAvailable ? {
    active_products: products.length,
    products_with_tax_code: withTaxCode.length,
    products_without_tax_code: products.length - withTaxCode.length,
    tax_codes_in_use: count(withTaxCode, (p) => p.tax_code ?? "none"),
    active_prices: prices.length,
    price_tax_behavior: count(prices, (p) => p.tax_behavior ?? "unspecified"),
    recurring_prices: prices.filter((p) => p.interval !== null).length,
    currencies_in_use: Object.keys(count(prices, (p) => p.currency)).sort(),
  } : null,
  subscriptions:
    subsByStatus === null
      ? null
      : {
          total: subscriptions?.length ?? 0,
          active: subsByStatus.active ?? 0,
          by_status: subsByStatus,
        },
  recurring_revenue:
    subscriptions === null
      ? null
      : {
          mrr_usd: Math.round(mrrUsd * 100) / 100,
          arr_estimate_usd: Math.round(mrrUsd * 12 * 100) / 100,
          active_subscriptions_counted: subsCounted,
          items_excluded_usage_based: itemsSkippedUsage,
          items_excluded_missing_fx: itemsSkippedFx,
          basis:
            "Active subscriptions only, priced from the subscription's own line items and normalised to a monthly amount. ARR is MRR multiplied by 12 — it is an extrapolation of today's book, not a forecast and not last year's revenue. One-off sales are not included. Discounts, coupons and usage-based prices are not modelled.",
        },
  detected_integration: {
    detectable: checkout?.readable ?? false,
    patterns: detected,
    checkout_sessions: checkout?.checkout_sessions ?? null,
    sessions_by_mode: checkout?.sessions_by_mode ?? null,
    sessions_from_payment_link: checkout?.sessions_from_payment_link ?? null,
    payment_links_defined: checkout?.payment_links_defined ?? null,
    note: "Detected from the merchant's own Checkout sessions and invoices, not from what they said. An account may run more than one pattern. When patterns is empty, ask — do not assume the supported case.",
  },
  invoice_coverage: invoiceLinkAvailable
    ? {
        charges_in_window: charges.length,
        charges_with_invoice: chargesWithInvoice,
        charges_without_invoice: charges.length - chargesWithInvoice,
        pct_with_invoice:
          charges.length > 0
            ? Math.round((chargesWithInvoice / charges.length) * 1000) / 10
            : 0,
      }
    : null,
  requirements,
  ...(warnings.length > 0 && { warnings }),
  methodology_notes: [
    "Catalogue figures cover ACTIVE products and prices only; archived ones are not fetched.",
    "Tax codes are reported as they are. The XBorderCo docs require a Stripe tax code that XBorderCo accepts, and publish no list of accepted codes.",
    `The requirement checks follow the XBorderCo docs as synced on ${integration._meta.synced}. Each check names its docs page. "Cannot tell" means the data cannot answer the check; it is not a pass.`,
    "Stripe Tax status comes from the account's tax settings; 'null' means the settings were unreadable or Stripe Tax was never configured.",
    "Invoice coverage counts charges linked to an invoice. It is a signal about integration shape, not a verdict — a one-off Hosted Checkout sale has no Stripe invoice until XBorderCo creates one. The integration type is confirmed by the merchant or by detected Checkout sessions and invoices, never inferred from this figure alone.",
    "MRR covers active subscriptions only and excludes one-off sales. ARR is MRR multiplied by 12 — an extrapolation of the current book, not a forecast and not a record of last year.",
  ],
});
console.log(JSON.stringify({ status: "ok", written_to: path }, null, 2));
