# Customer insights — who's gone quiet, and what each customer buys

> Status: **built** (2026-12-16; see CLAUDE.md §20). Companion to
> `docs/plan-debt-collection.md`.

**Rule from the owner:** customer analytics live on the **Customers** page and the
customer's own page. **Nothing on Home.**

## What exists today

- `intelligence.ts` → `creditCandidates()` already detects a **customer-winback**:
  an A/B-class customer (top 95% of lifetime spend), 3+ purchases, whose time since
  the last purchase is over 14 days and over 1.5× their usual gap between visits. It
  only shows as an item in the Intelligence brief, **which is on Home** for seniors
  (`IntelligenceBriefPanel`, `HomeScreen.tsx` ~l.282/319).
- The Customers screen (`CustomersScreen.tsx`) is only about debt: balance, limit
  and aging.
- The customer page (`CustomerDetailScreen.tsx`) has tabs *Open sales*, *Recent
  activity* and *Collection*. It shows no products.

## 1. One shared activity model

Add `src/main/services/customerActivity.ts`. The winback check and the new screens
both use it, so they can't disagree.

For each customer, over non-voided sales and net of customer returns:
`firstPurchase`, `lastPurchase`, `visits`, `usualGapDays` (span ÷ (visits − 1)),
`daysSinceLast`, `spend30`, `spendPrev30`, `spend90`, `lifetimeSpend`, `class`
(A/B/C by lifetime spend, the same as today).

**Status** (pure function, unit-tested):

| Status | Rule |
|---|---|
| **New** | fewer than 3 visits and first visit within 30 days |
| **Active** | `daysSinceLast` ≤ max(14, 1.5 × usual gap) |
| **Slowing** | still active, but `spend30` < 50% of `spendPrev30` (and `spendPrev30` > 0) |
| **Gone quiet** | `daysSinceLast` > max(14, 1.5 × usual gap) |
| **Lost** | `daysSinceLast` > max(90, 4 × usual gap) |
| **Never bought** | no sales |

Customers with fewer than 3 visits have no usual gap; they use 30 / 90 days.
`creditCandidates()` keeps its winback item but reads the status from here.

Indexes `idx_sales_customer` and `idx_sale_lines_sale` already cover these
queries, so no migration is needed.

## 2. Customers page → **Activity** view

`CustomersScreen.tsx` gets a switch at the top, **Who owes** | **Activity** (the
`Segmented` component). *Who owes* is today's screen, unchanged.

**Activity**:
- A strip of counts: Active · Slowing · Gone quiet · Lost · New. Clicking one
  filters the list. The default filter is **Gone quiet**.
- Table: customer, type (walk-in / wholesale / route), last bought ("23 days
  ago"), usual gap ("every 6 days"), last 30 days vs the 30 before (GH₵ and an
  arrow), lifetime spend, status. Sorted by lifetime spend within the filter, so
  the customers worth the most come first.
- Clicking a row opens the customer page on the new *What they buy* tab.
- Search by name or phone, as on *Who owes*.

IPC: `customer:activity-list`. The work runs in main, so LAN phones get the same
results.

## 3. Customer page → **What they buy** tab

A fourth tab on `CustomerDetailScreen.tsx`. Period: 30 days / 90 days / 1 year /
All (default 90).

- **Headline:** visits, spend, average per visit, usual gap, last visit, status.
- **Products table:** product, quantity in the product's primary unit
  ("12 crates + 4"), spend, times bought, last bought, trend against the previous
  period of the same length.
- **Stopped buying:** products this customer bought at least 3 times but not
  for 2× their usual gap (minimum 21 days) before their own last visit, with the
  date they last bought each. It's measured from that visit so that a customer
  who stopped coming altogether doesn't list everything they ever bought.
  For a retailer, this is the line that says "they used to take Club from us".
- **Monthly spend:** a small bar chart of the last 12 months.

Quantities come from `sale_lines.quantity` (canonical) and are shown in
the product's primary unit via `product_units`, the same as the sale screen.
`customer_return_lines` are in display units (`applies_to_unit_id`) and are
converted to canonical before they are netted off.

IPC: `customer:product-insights` `{ customerId, days }`.

## 4. Take it off Home

- `IntelligenceBriefPanel` on Home leaves out `category = 'CUSTOMER'` items.
  They stay in the full Intelligence screen, and the Activity view is where they
  are acted on.
- `docs/plan-debt-collection.md` step 4 (the debt nudge) moves from Home to the
  Customers page for the same reason.

## Who sees it

The same people who can open Customers today. Lifetime spend sits next to balances
they already see. If owners want spend hidden from cashiers, gate the Activity view
and the spend columns to SUPERVISOR+.

## Verifying

- `tests/customerActivity.test.ts`: each status boundary, the fewer-than-3-visits
  fallback, voids excluded, returns netted, crate/bottle conversion,
  "stopped buying".
- `tests/customer-insights-ui.test.tsx`: Activity filters and counts,
  *What they buy* period switch, nothing new on Home.
- Plus `tests/friendly-ui.test.tsx` (Friendly reaches Customers from its tile).

Seed data: `npm run seed:reset` has customers but needs a few backdated sales to
show each status. Add them to the fixture.
