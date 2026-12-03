# XBorderCo integration requirements

Synced: 2026-12-02, from the XBorderCo docs (docs.xborderco.com): docs commit
`89850681` plus the branch `docs/checkout-sessions-invoice-api`. Each requirement names its docs page. The docs site needs a sign-in;
XBorderCo gives the credentials to each merchant.

XBorderCo works with Stripe only. For XBorderCo to cover a sale, three things
must be in place
([How it works](https://docs.xborderco.com/overview/how-it-works/)):

- the full billing address of the customer;
- a Stripe tax code on each product, and products that are digital goods;
- an invoice, a subscription or a Checkout Session in Stripe.

If one is missing, the sale stays the merchant's liability, and the merchant is
paid as normal. No requirement below stops a payment.

## Where to look

| Call (Node names; other SDKs use the same resource names) | Sale path type |
|---|---|
| `checkout.sessions.create`, hosted or with `ui_mode` `"embedded_page"` (`"embedded"` in older API versions) | Checkout Sessions |
| `checkout.sessions.create` with `ui_mode` `"form"` or `"elements"` (`"custom"` in older API versions) | Checkout Sessions, not tested: say so in the report |
| `invoices.create`, `invoiceItems.create`, `subscriptions.create` | Invoice API |
| `setupIntents.create`, `confirmSetup`, `PaymentElement`, `AddressElement` | Invoice API (the payment-method step) |
| `paymentLinks.create`, or a `buy.stripe.com` URL in the code | Payment Link |
| `paymentIntents.create`, `confirmPayment`, `confirmCardPayment` with no invoice or subscription behind it | Bare PaymentIntent: not handled |
| `charges.create` | Legacy Charges API: not documented, see X2 |
| `customers.create`, `customers.update`, `products.create`, `prices.create`, `price_data` | Supporting calls: address and tax code |

**Names.** The XBorderCo docs name two code-based types. "Checkout Sessions" is
a `checkout.sessions.create` on a page that Stripe hosts, or shown on the
merchant's site with `ui_mode: "embedded_page"` (`"embedded"` in older API
versions). Stripe names the second form Embedded Checkout. A sandbox run on
2 December 2026 showed that both give the same result, so the same rules, H1
and H2, apply to both. XBorderCo has not tested `ui_mode` `"form"` or
`"elements"` (`"custom"` in older API versions). Classify them as Checkout
Sessions, and say in the report that this form is not tested. "Invoice API" is
Stripe Elements on the merchant's site, with an invoice or a subscription that
the merchant's code creates. Use these two names in the report.

A PaymentIntent that Stripe creates for an invoice or a subscription (for
example `latest_invoice.payment_intent`, or `confirmPayment` on a subscription's
client secret) is not a bare PaymentIntent.

## Checkout Sessions

Docs: https://docs.xborderco.com/technical/checkout-sessions/

| Id | Requirement | Met when | If not met |
|---|---|---|---|
| H1 | Full billing address | Each `checkout.sessions.create` sets `billing_address_collection: "required"`. Absent or `"auto"` is not met. | Stripe can collect no address, and the sale stays the merchant's liability. |
| H2 | `invoice_creation` off on one-off sessions | No session with `mode: "payment"` sets `invoice_creation` (or it sets `enabled: false`). Does not apply to `mode: "subscription"`. | Stripe creates its own invoice, and XBorderCo cannot write its footer on it. |

Not needed: `customer_creation`, `setup_future_usage`. Do not report them.

## Invoice API

Docs: https://docs.xborderco.com/technical/invoice-api/

| Id | Requirement | Met when | If not met |
|---|---|---|---|
| E1 | An invoice or a subscription for each sale | Each sale path creates a Stripe invoice (`invoices.create` with invoice items) or a subscription. A path that charges with a PaymentIntent only is not met. | XBorderCo does not see the sale. The sale stays the merchant's liability. |
| E2 | Full billing address on the customer | Before the invoice or subscription is created, the code writes `address` on the customer (`customers.create` or `customers.update`) with `line1`, `city`, `postal_code`, `country`, and `state` where the country has one. The frontend collects them (the Address Element in `mode: "billing"` does). An address with only `country`, or only a postal code, is not met. | With no country, the sale stays the merchant's liability. With a country only, XBorderCo cannot print the full address on its tax invoice; the docs require the full address. |
| E3 | Line items attached to the draft invoice | For a one-off invoice, each `invoiceItems.create` passes `invoice: <the draft's id>`. Also met: the code creates the items first, then creates the invoice with `pending_invoice_items_behavior: "include"`. | An invoice with no lines has no amount to charge. |
| E4 | `auto_advance: false` on the draft invoice | Each `invoices.create` for a one-off sale sets `auto_advance: false`. `true` is not met. If the code leaves it out, report not met and tell the merchant to set it. | XBorderCo finalises the draft. With `true`, Stripe can finalise it first. |
| E5 | The code does not finalise the one-off invoice | The code creates the draft and stops. It does not call `invoices.finalizeInvoice`, `invoices.pay` or `invoices.sendInvoice` on it. XBorderCo pauses the draft, writes its footer and finalises it. | The docs say "Do not finalise the invoice yourself". They do not state the result; report it as not met and quote that line. |

## Payment Links

Docs: https://docs.xborderco.com/technical/payment-links/

| Id | Requirement | Met when | If not met |
|---|---|---|---|
| P1 | Full billing address | Each `paymentLinks.create` sets `billing_address_collection: "required"`. | With no address, the sale stays the merchant's liability. |
| P2 | Subscriptions only | Each Payment Link sells recurring prices. A link for a one-off product is not met: support is coming soon. | XBorderCo does not support the sale yet. Use Checkout Sessions or the Invoice API for a one-off payment. |

A Payment Link made in the Stripe dashboard is not in the code. If the code
only holds a `buy.stripe.com` URL, P1, P2 and T1 are "cannot tell".

## Every type

| Id | Requirement | Met when | If not met | Docs |
|---|---|---|---|---|
| T1 | A Stripe tax code on each product | Where the code creates products, each has `tax_code` (`products.create`, or `price_data.product_data.tax_code` on an inline line item). An inline `product_data` with no `tax_code` is not met. Where a seed or setup script in the code creates the products with `tax_code`, and the sale paths use those products, it is met: say that the script must have run on the account. Where the code passes a price ID and no code creates the product, the product lives in Stripe: "cannot tell". This check sees that a code is set. It does not check which code. | If one product has no tax code, the whole sale stays the merchant's liability. | https://docs.xborderco.com/overview/how-it-works/ |
| T2 | The products are digital goods, and not adult or gambling products | Ask the merchant (see SKILL.md, step 6). Met when the merchant says that each product is a digital good or service, and that none is related to the adult industry or to gambling. Not met when the merchant says otherwise. "Cannot tell" when the merchant does not answer. One finding for the whole codebase. | XBorderCo supports certain digital goods only. Another product leaves the sale the merchant's liability. | https://docs.xborderco.com/overview/how-it-works/ |

## Paths that XBorderCo does not handle

| Id | Path | Finding | Docs |
|---|---|---|---|
| X1 | Bare PaymentIntent: the card is charged with a PaymentIntent only | Report it as E1, not met. One finding; do not add a separate X1 finding. | https://docs.xborderco.com/technical/invoice-api/ |
| X2 | Legacy Charges API (`charges.create`) | Cannot tell. The docs do not name it. A charge with no invoice, subscription or Checkout Session does not meet "What XBorderCo needs". Tell the merchant to confirm with XBorderCo. | https://docs.xborderco.com/overview/how-it-works/ |
| X3 | A payment provider other than Stripe | Not met for that path. XBorderCo works with Stripe only. | https://docs.xborderco.com/ |

## Notes, not requirements

Report these in the report's "Notes" section. They are not findings, and they
do not count in the result line. Report a note once for the codebase, and only
when its condition is true.

- **`tax_behavior: "exclusive"` on a price.** XBorderCo does not read
  `tax_behavior`. It treats every price as tax-inclusive: the customer pays the
  price, and the tax is inside it.
  Docs: https://docs.xborderco.com/overview/tax-pricing/
- **`automatic_tax: { enabled: true }`.** XBorderCo turns off Stripe automatic
  tax on each draft that it covers. It cannot do so on the first invoice of a
  subscription, which Stripe finalises at once: that invoice shows Stripe's tax
  figure, and XBorderCo's tax invoice is the tax document.
  Docs: https://docs.xborderco.com/technical/subscriptions/
- **`tax_id_collection` is missing from every Checkout Session.** Report this
  note only when no session sets `tax_id_collection: { enabled: true }`. The
  setting is optional. It lets
  a business enter its EU VAT number on a Checkout Session.
  Docs: https://docs.xborderco.com/overview/b2b-reverse-charge/
- **The code sets `billing_cycle_anchor` or `proration_behavior` for
  XBorderCo.** A subscription needs neither.
  Docs: https://docs.xborderco.com/technical/subscriptions/
- **A `test_` Payment Link URL or a test key name.** The live link or key can
  be set in another place; say that this check saw only the test one.

## Not visible in code

Put these in the report's "Check by hand in Stripe" section.

- **The default invoice footer.** Settings → Billing → Invoices → Default
  footer must read: "Tax handled by XBORDERCO LIMITED" and "For your tax
  invoice, go to https://api.xborderco.com/inv/s". The first invoice of each
  subscription takes it.
  Docs: https://docs.xborderco.com/overview/installation/
- **The tax code on each product made in the dashboard.** Each product must
  have a tax code set. `stripe products list` shows the `tax_code` of each
  product, if the merchant has the Stripe CLI.
- **Each Payment Link made in the dashboard**: "Collect customers' addresses"
  is on, and the link sells a subscription.
- **The XBorderCo Stripe App is installed, and each jurisdiction is turned
  on.** Each jurisdiction is off until the merchant turns it on.
  Docs: https://docs.xborderco.com/overview/installation/
