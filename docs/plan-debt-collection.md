# Debt collection — finishing what's there

> Status: **all five steps built** (2026-12-17; see CLAUDE.md §21). Step 5 (sync)
> shipped in v0.4.16 and its central views are deployed. Decisions taken: the credit limit stays a hard refusal at the till;
> the reminder is English, and the owner can reword it.
>
> Built differently from the plan: *Money owed to us* is a **To chase** view on
> the Customers page (beside *Who owes* and *Activity*), not a separate screen;
> the reminder wording is edited in Settings → **Payments**, not Receipt.

## What already exists

Most of the collection workflow was built with migration `0040_debt_collection.sql`:

| Piece | Where |
|---|---|
| Credit limit, cash-only, blocked flags, **enforced at sale** | `completeSaleCore`, `src/main/services/sales.ts` (~l.380, ~l.636) |
| Due date per credit sale from the customer's terms | `sales.credit_due_date`, `credit_terms_days` |
| Debt status per sale (CURRENT / OVERDUE / PROMISED / RECOVERABLE / DOUBTFUL / DEAD; the last two senior-only) | `setSaleDebtStatus`, `src/main/services/debtCollection.ts` |
| Follow-up log (call, WhatsApp, visit, SMS; outcome; next follow-up date) | `recordDebtFollowUp`, table `customer_debt_followups` |
| Payment promises (amount + date, OPEN/KEPT/BROKEN/CANCELLED) | `customer_payment_promises` |
| Per-customer **Collection** tab, aging buckets, statement | `CustomerDetailScreen.tsx`, `CustomerStatementModal.tsx` |
| Shop-wide collection queue, sorted by days overdue then amount | `listDebtCollectionQueue` → IPC `debt-collection:queue` |

## The gaps

1. **No "who to chase today" screen.** The queue IPC exists but no screen calls
   it. Today the owner has to open customers one by one.
2. **Nothing prompts anyone.** Follow-ups that are due and promises that are due
   never show up on Home.
3. **Promises never settle themselves.** A payment doesn't mark a promise KEPT. A
   promise past its date doesn't turn BROKEN, and its sale stays PROMISED (so it
   looks handled) until someone changes it by hand.
4. **No reminder message.** "WhatsApp" is only something staff can record. Nobody
   can send one from Counter.
5. **Follow-ups and promises don't sync.** `0040` has no `sync_outbox` triggers,
   so HQ and the central store never see collection activity.

## Plan, in order

### Step 1 — Settle promises automatically (main only)

- In `recordCustomerPayment` (`customerCredit.ts`), in the same transaction: when the
  customer's payments since an OPEN promise was made reach its amount, mark it
  **KEPT** and set `fulfilled_payment_id`. A partial payment leaves it OPEN.
- Add `expireBrokenPromises(db, now)`. It marks OPEN promises with
  `promise_due_date < today` as **BROKEN**, and moves any sale still `PROMISED`
  back to `CURRENT`, so it shows as OVERDUE again. It runs at boot and when the
  queue loads, and is audited as `PAYMENT_PROMISE_BROKEN` (actor SYSTEM).
- A broken promise counts toward `brokenPromises` in `intelligence.ts`, which
  already reads it.
- Tests: `tests/debtPromises.test.ts`: kept on a full payment, open after a part
  payment, broken after the date, sale status restored, idempotent on re-run.

### Step 2 — "Money owed to us" screen

- New screen `DebtCollectionScreen.tsx` built on `debtCollectionQueue`, **grouped
  by customer**: name, phone, total owed, oldest days overdue, status, open
  promise, next follow-up. Sort: promises due today, then follow-ups due, then
  oldest overdue.
- Filters: *Due today* (default) / *All overdue* / *Promised* / *Everyone who owes*.
- A row opens the customer's Collection tab. Row actions: **Remind** (step 3),
  **Log a call**, which opens the existing `FollowUpForm` in a dialog, and **Take
  payment**.
- Reached from Home → Customers ("Money owed to us"), and in Friendly from the
  Customers tile. The queue groups by customer, so it needs no new SQL beyond a
  `groupByCustomer` helper.
- Roles: everyone can see it and log calls. Status changes keep their current
  role rules.

### Step 3 — WhatsApp / SMS reminder

- **Remind** builds a message from a template and opens it pre-filled for the
  worker to send themselves. Counter sends nothing itself, so no gateway, no cost
  and no API keys:
  - **Desktop:** `https://wa.me/<233…>?text=…` through a new main-side
    `shell:open-reminder` IPC. It accepts **only** `wa.me` and `sms:` URLs built
    in main from the customer id, never a URL from the renderer.
  - **LAN phone:** a plain `<a href>` to the same link, opened by the phone's own
    browser, so the phone's WhatsApp opens. This needs no host action.
- Default template (editable in Settings → Receipt, OWNER/FOUNDER):
  > Hello {name}, this is {shop}. Your balance with us is GH₵ {owed}
  > ({oldest} days overdue). Please pay by {date}. Thank you.
- Opening the link records a follow-up (`WHATSAPP` or `SMS`, outcome
  `REMINDER_SENT`), so the log shows who reminded whom and when. The default next
  follow-up is +3 days.
- Optional: an "Attach statement" line listing the open sales, which reuses the
  `CustomerStatementModal` data.
- Phone numbers are already stored as `+233XXXXXXXXX` (`src/shared/lib/phone.ts`),
  so building the link is a matter of formatting.

### Step 4 — Nudge on the Customers page (not Home)

- Owner's rule: customer information stays off Home. The Customers page gets one
  line above its list:
  *"3 customers to chase today · GH₵ 1,240 · 1 promise due."* It opens step 2's
  screen. It is hidden when the count is zero. Counts come from one cheap query
  (`debtCollectionCounts`).

### Step 5 — Sync (built, not deployed)

- Migration `0060_debt_collection_sync.sql`: `sync_outbox` triggers on
  `customer_debt_followups` and `customer_payment_promises` (insert + update),
  and it queues the rows written before it once. Both tables are in
  `SYNCED_EVENT_TABLES` and `MUTABLE_EVENT_TABLES` (`src/shared/sync.ts`).
- Central: nothing new to store. `ingest` keeps every up-flow table in
  `shop_events`, upserted on (company, shop, table, row id), so a promise's
  later KEPT / BROKEN overwrites its OPEN. `ingest` has no table allow-list and
  needs no change. `supabase/migrations/20261216000000_debt_collection_central.sql`
  adds typed views `customer_debt_followups_central` and
  `customer_payment_promises_central` (security_invoker, like `sales_central`).
- Deploy (needs the owner's go-ahead): `supabase db push --linked` against
  `tlphcclhhwgwhwbeabqh`. Tills push these rows once they run 0060, whether or
  not the views are deployed.
- Tests: `tests/syncPush.test.ts` (debt collection sync),
  `tests/debt-collection-sync-migration.test.ts`, `tests/syncOutbox.test.ts`.

## Decisions needed before building

- **Over the limit at the till:** today it is a hard refusal. Keep it, or let a
  supervisor/owner override it with their PIN (audited, and on the owner's
  Supervisor actions list like other direct actions)? The recommendation is
  **keep it hard** for now. It's a shrinkage control and nobody has asked for
  the override.
- **Reminder wording/language:** is English enough, or should there be a Twi
  template too?
- **Sending automatically** (scheduled SMS through a gateway) is deliberately
  left out. It costs money, needs the internet and sends customer phone numbers
  to a third party. Revisit if shops ask.

## Verifying

`npx vitest --run tests/debtPromises.test.ts tests/debt-collection-ui.test.tsx tests/friendly-ui.test.tsx`,
plus a manual pass: create a credit sale with past terms, record a promise,
let it lapse, check the queue, send a reminder from desktop and from a LAN phone.

Steps 1–4 are local and ship in one release. Step 5 needs a central deploy
and can follow on its own.
