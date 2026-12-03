---
name: xbc-integration-check
description: "Review a merchant's own code that takes payments through Stripe, and say whether it meets the XBorderCo integration requirements: each requirement comes back as met, not met or cannot tell, with the file and line and the XBorderCo docs page. Use when a merchant wants to check, verify or prepare their Stripe integration (Checkout Sessions, invoices, subscriptions, Payment Links, Stripe Elements) for XBorderCo, or asks whether their checkout code is ready for XBorderCo."
compatibility: Read access to the merchant's codebase. No Stripe key, no network access, no install step.
---

# xbc-integration-check — does this code meet the XBorderCo requirements?

You read the merchant's code and report. You change nothing and you connect to
nothing.

## Hard rules

- Read only. Do not edit the code, and do not call Stripe. Do not ask for a
  Stripe key: this check needs none.
- Do not read `.env` files or print secrets. A committed `.env.example` with
  placeholder values is not a secret; you can read it. A variable name such as
  `STRIPE_SECRET_KEY` in code is enough evidence.
- Every requirement comes from `requirements.md` in this directory. Do not add
  requirements from memory, and do not fetch docs.xborderco.com: the site needs
  a sign-in. If the user pastes or attaches a newer docs page, that page wins
  over `requirements.md`; say so in the report.
- Each finding is one of **met**, **not met** or **cannot tell**. "Cannot tell"
  is a correct answer when the fact is not in the code (a setting in the Stripe
  dashboard, a value that arrives at run time). Never guess to avoid it.
- Each finding names its evidence as `file:line` and the docs page.

## Steps

1. **Read `requirements.md`** in full.
2. **Find every place the code creates a sale in Stripe.** Search the whole
   repository, backend and frontend, in each language present. Search for the
   API calls in the "Where to look" table of `requirements.md`, and for raw
   HTTP calls to `api.stripe.com`. Exclude dependencies, build output and
   tests, and say what you excluded. A seed, setup or admin script that
   creates products, prices or Payment Links in Stripe is part of the code:
   include it. A script that only builds test fixtures is a test.
3. **Name the integration type of each sale path**: Checkout Sessions, Invoice
   API, Payment Link, or a path that XBorderCo does not handle. One
   codebase can have several.
4. **Follow each path to its values.** A parameter is often set in a helper, a
   config object or a spread. Follow it until you see the literal value, or
   until it leaves the code (an environment variable, a database row, a
   request body). If it leaves the code, the finding is "cannot tell", and you
   say where the value comes from. If the code can send a value that fails a
   requirement, under a run-time condition, the finding is "not met": name
   the condition.
5. **Apply each requirement that fits the path's type.** Skip the ones that do
   not fit, and do not list them. Write one finding for each requirement on
   each sale path. A bare PaymentIntent path gets one finding, E1, and no
   other E requirement. A path through another payment provider gets one
   finding, X3, and no other. One call that serves several modes (one-off
   and subscription, hosted and embedded) is one path, unless a requirement
   gives a different result for each mode.
6. **Ask the merchant one question**, for requirement T2: "Are all the products
   that you sell digital goods or services, and is none of them related to the
   adult industry or to gambling?" Ask it once. Do not ask anything else.
7. **Write the report** in the format below. Save it as
   `xbc-integration-check.md` in the root of the merchant's repository only if
   the user asks for a file; otherwise answer in the chat.

## Report format

```markdown
# XBorderCo integration check

Checked: <date>. Requirements: XBorderCo docs as of <synced date in requirements.md>.
Result: <N> met, <N> not met, <N> cannot tell. (Count findings: one for each requirement on each sale path. Do not count notes.)

## Sale paths found

| Path | Type | Where |
|---|---|---|
| Pro plan checkout | Checkout Sessions, subscription | `api/checkout.ts:41` |

## Findings

### Not met

**<requirement id> <requirement name>** (<sale path>) — `file:line`
What the code does. What to change (one or two lines of code if that is
clearer). Result if unchanged: <the consequence from requirements.md>.
Docs: <page URL>

### Cannot tell

**<requirement id> <requirement name>** (<sale path>) — `file:line` or "not in the code"
What is missing, and the exact place to look (a dashboard setting, a config
value).
Docs: <page URL>

### Met

One line each: **<id> <name>** (<sale path>) — `file:line`.

### Notes

Only the notes from requirements.md that apply. Omit the heading if none does.

## Check by hand in Stripe

The items from "Not visible in code" in requirements.md, as a checklist.
```

Put "Not met" first. If no sale path is found, say so, list what you searched
for, and stop: do not report requirements as met.

## What this check does not cover

Say this once at the end of the report: the check reads code only. It does not
read the Stripe account, so it cannot see products, prices, Payment Links or
settings made in the dashboard. It does not say which countries XBorderCo
covers or what tax the merchant owes; the `xbc-analyze` skill does that.
