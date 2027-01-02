# Counter — Operator runbook & build notes

Keyboard-first Electron POS for a Ghanaian beverage shop. Anti-shrinkage
forensics on every cedi.

This file is the practical companion to the design docs. If the design doc
asks "what should this do?", this file answers "how do I run it, build it,
and recover when it breaks?"

## 1. Quick start (developer)

```bash
npm install
npm run db:reset      # wipes the dev DB and reapplies all migrations
npm run dev           # vite + electron in dev mode (auto-cleans dist-electron)
```

Two seed scripts are also available, depending on the situation:

- `npm run seed:reset` — destructive. Nukes business data (sales, customers,
  products, stock, etc.) and replants a realistic fixture set. Keeps workers,
  locations, lookup tables, schema_migrations, device_config — so the
  first-run wizard doesn't re-fire. Useful for testing whole workflows from
  a known-good starting state.
- `npm run seed:demo` — idempotent additive. Inserts a handful of `DEMO_*`
  products with two units each (canonical + bigger purchase unit), primary
  unit selections, opening stock. Skips SKUs that already exist. Useful for
  poking the units / pricing UI without touching anything else.

If the renderer hangs on "Loading…" after edits to main/preload code, it's
almost always a stale `dist-electron` cache. The `predev` script in
`package.json` wipes it automatically on every `npm run dev`. To force
manually: `npm run clean`.

The app stores its DB at `<userData>/counter.db` in dev and production alike
(on macOS, `~/Library/Application Support/Counter/`). `db:reset` and
`db:migrate` target the same file; set `COUNTER_USER_DATA` to point them
elsewhere. Photos for breakage live under
`<userData>/photos/breakage/YYYY/MM/`.

## 2. Building installers

The build is shaped by `build` in `package.json` (electron-builder). Paths below
use `${version}` from `package.json`.

| Command            | Output                                                          |
|--------------------|------------------------------------------------------------------|
| `npm run dist:win` | `release/${version}/Counter-Setup-${version}-x64.exe` (NSIS)    |
| `npm run dist:mac` | `release/${version}/Counter-${version}-arm64.dmg` (and -x64)    |
| `npm run dist:linux` | `release/${version}/Counter-${version}-x64.AppImage`         |

Targets configured: nsis (Windows), dmg (Mac), AppImage (Linux).

**Mac builds, one architecture per run.** Each `dist:mac*` script runs
electron-builder twice (`--mac dmg:arm64`, then `--mac dmg:x64`). Building both
in one run swapped the arm64 app's SQLite module for the x64 one while its
image was still being written; v0.4.0's Apple Silicon installers shipped that
way and opened no window. `scripts/verify-mac-native-modules.sh
release/*/*.dmg` checks every native module in a Mac image has the image's
architecture and the app's Electron ABI; the release workflow runs it before
upload. Run it on any Mac image you build locally too: after
`npm rebuild better-sqlite3` for the tests, electron-builder can package that
plain-Node build (it trusts a stale "already built" marker). Delete
`node_modules/better-sqlite3/build` before a local `dist:*` run to force a real
rebuild.

**VAT vs no-VAT variants.** Counter ships in two flavours from one codebase (see
§11). The `dist:*` commands above build the **no-VAT** installer. Append `:vat`
— `npm run dist:win:vat`, `dist:mac:vat`, `dist:linux:vat` — to build the **VAT**
installer (`Counter-VAT-Setup-${version}-x64.exe`, etc.). The `:vat` scripts set
`COUNTER_VAT=1` and use `electron-builder.vat.cjs` to give the VAT build a
distinct appId/name so both can install side by side. CI no longer builds
this variant (see below); build it locally if a shop needs it.

**Friendly variant.** `npm run dist:win:friendly` (and `dist:mac:friendly`,
`dist:linux:friendly`) builds **Counter Friendly** — the no-VAT build with large
illustrated buttons, simple wording and on-screen number pads (see §13). Output is
`Counter-Friendly-Setup-${version}-x64.exe` etc.; it installs beside Counter with
its own data.

**CI builds Counter Friendly only.** The shops run Friendly, so
`.github/workflows/release.yml` builds just `dist:{win,mac,linux}:friendly`
(artifacts `counter-friendly-windows`, `-macos`, `-linux`) and a `v*` tag
publishes only those installers. The standard, VAT and Counters builds still
work locally with their `dist:*` scripts; to bring one back to CI, add its row
to the matrix and its installer pattern to the release `files:` list.

**Mac and the local network.** macOS (15+) blocks an app from reaching devices
on the LAN — a network receipt printer — until the user allows it, and only
asks if the app declares why. `build.mac.extendInfo` sets
`NSLocalNetworkUsageDescription` for that. A dev run (`npm run dev`) is the
bare Electron app with no such declaration: a print to a `tcp://` printer can
fail at once with `EHOSTUNREACH` even though the printer answers from a
terminal. Start the dev app from a terminal that already has Local Network
access, or test printing with the packaged app.

### 2a. Cross-build caveat & the recommended path

`better-sqlite3` is a native module. **You cannot build a working Windows
installer from a Mac.** electron-builder will produce an .exe, but the
bundled `better-sqlite3.node` will be the macOS binary and the app will
crash on launch on Windows.

**Recommended: GitHub Actions.** This repo ships
`.github/workflows/release.yml` — a 3-OS matrix (windows-latest,
macos-latest, ubuntu-latest) that builds the right native binary on each
runner. Two ways to trigger it:

- **Tagged release** (recommended): bump the version in `package.json`,
  commit, then `git tag v0.1.1 && git push --tags`. Actions builds all
  three installers and attaches them to a GitHub Release matching the
  tag. Download the `.exe` from the Release page and copy it to the
  counter PC.
- **Manual run**: from the GitHub UI go to Actions → Release → Run
  workflow. The installers are uploaded as workflow artifacts (no
  Release is created).

Both paths use the same matrix; the only difference is whether a Release
gets created. The .exe is not code-signed for v0.x — Windows SmartScreen
will warn the user; they click "More info" → "Run anyway".

**Fallback: build on the target OS.** Plug into the counter PC, install
Node 20 and Git, clone the repo, `npm install`, `npm run dist:win`. The
`.exe` lands in `release/<version>/`. The `postinstall` script runs
`electron-builder install-app-deps` to rebuild native modules against the
Electron ABI; that's why a fresh clone on the target machine works, but
copying `node_modules` across OS lines does not.

## 3. Installing on the counter PC (Windows)

1. Copy `Counter-Setup-<version>-x64.exe` to the PC (USB stick, network share,
   whatever). Verify the file size matches the build machine's copy — a
   truncated installer is the most common ghost.
2. Double-click the installer. NSIS prompts for an install path; the
   default (`C:\Users\<user>\AppData\Local\Programs\Counter`) is fine for
   a single-user install. The installer creates a Desktop shortcut and a
   Start Menu entry called "Counter".
3. Launch Counter. The first run will:
   - Create the SQLite database at
     `C:\Users\<user>\AppData\Roaming\Counter\counter.db`
   - Apply every bundled migration
   - Show the **first-run owner setup wizard** — enter dad's name, phone,
     and PIN, and pick what the shop sells (§19). This becomes the OWNER
     account.
   - After the recovery code, offer to **start the shop's books** (§18): tick
     whether the shop banks, type the money in the till, safe and MoMo, and
     Counter's reports are real figures from the first sale.
4. Log in with the OWNER PIN. Open Settings → Workers to add cashiers
   and supervisors. Settings → Suppliers to seed beverage suppliers.
   Settings → Products to add the catalog. Then run an Opening Stock
   receipt to seed inventory.

### Receipt printer

Counter prints from the host PC only. Phones and tablets on the LAN (§9)
never print themselves: their sales print on the host's **Door printer**,
desktop sales on the **Counter printer** (Settings → Shop → Look & printers).
A Door printer left on **Same as Counter** (empty) prints on the Counter
printer, so a one-printer shop sets one printer and is done. With neither set,
prints fail and queue for reprint. Each takes one of:

| Setting | Interface | Use |
|---|---|---|
| USB / installed | `printer:<OS name>` | Picked from a list of the printers installed on the host. It doesn't need to be the OS default. |
| Network IP | `tcp://192.168.1.50:9100` | Ethernet/Wi‑Fi printer. Reserve its IP on the router. Needs a local network, not internet. |
| Default | `printer:auto` | Whatever the host's OS default printer is |

**Printed receipts look like the on-screen preview.** Both come from one row
list (`receiptBlocks` in `src/shared/lib/receipt.ts`): the same labels, order,
GHS amounts and unit prices. They print as a **picture in Verdana**: the main
process draws the page in a hidden offscreen window
(`src/main/printer/electronRaster.ts`) at one pixel per head dot (576 on 80 mm,
384 on 58 mm) and sends it as ESC/POS raster (GS v 0, `receiptImage.ts`). Text
stays 20 dots inside the head's edges, where the outer elements print faint,
plus any side margin beyond the head's own unprinted edge. Density sets the line
height and Bold the weight. A saved setting applies to the next print.

If drawing fails (or `COUNTER_RECEIPT_TEXT_ONLY=1`), the receipt prints in the
printer's own monospace Font A instead, from the same rows: 48 characters a line
on 80 mm, 32 on 58 mm (`receiptColumns`), ESC 3 line spacing 26/32/42 dots, the
shop name and TOTAL double height. Tests and the dev LAN server always use this.

A network printer that doesn't answer fails with the reason in the message:
no answer within 1.5 s (off, unplugged, wrong IP), `ECONNREFUSED` (something
else at that IP) or `EHOSTUNREACH` (not reachable from this PC — another
subnet, or on a Mac, Local Network access not allowed). A printer that came
with a fixed factory IP on another subnet (e.g. `192.168.0.118` on a
`192.168.1.x` network) has to be moved: print its self-test page (hold FEED
while switching on) for the address, reach its web page from a PC with an
address on that subnet, set an IP on the shop's network, and power-cycle it.

`printer:` specs go **raw through the OS spooler** (`src/main/printer/spooler.ts`):
on Windows a PowerShell call to winspool `WritePrinter` (datatype RAW), on
macOS/Linux `lp -o raw`. node-thermal-printer's own `printer:` interface needs
a native driver module Counter doesn't ship, so it is never used. A missing
printer, a paused/offline queue or a stuck spooler (10 s,
`COUNTER_PRINTER_SPOOL_TIMEOUT_MS`) fails the print and queues a reprint. A
`tcp://` printer is probed with a 1.5 s socket timeout instead.

**A USB receipt printer needs no vendor driver.** Counter sends raw ESC/POS, so
on Windows, when no USB printer is installed, Settings offers **Set up USB
receipt printer**. It adds a printer called **Counter Receipt** on the first
free `USB00x` port with Windows' built-in *Generic / Text Only* driver. Windows
creates that port when the printer is plugged in, driver or not. This raises
one administrator (UAC) prompt, so it only runs from the counter PC itself,
never from a phone. It is audited as `PRINTER_USB_SETUP`.

On a fresh counter PC:

1. Plug in the receipt printer and switch it on.
2. Settings → Shop → Look & printers → Counter printer: pick it from the list. If
   it isn't there, press **Set up USB receipt printer** and answer **Yes**.
3. Press **Test print**. Leave the Door printer on **Same as Counter** unless
   the door has its own printer.

If a vendor driver is already installed, the printer is in the list under its
own name. Pick that instead. A Windows "offline" flag isn't always accurate
for USB printers. If Test print succeeds but nothing comes out, check the
Windows print queue.

Verify with `npx vitest --run tests/printer-spooler.test.ts tests/printer-network.test.ts tests/receipt-image.test.ts tests/printer-picker-ui.test.tsx`.

**Printing on command.** The receipt preview's **Print** (F8, from Recent sales,
the sale screen or a customer) sends the receipt to the receipt printer set
here when a supervisor, owner or founder is signed in, audited as
`RECEIPT_REPRINTED_ON_DEMAND`; **Other printer…** still opens the OS dialog.
Cashiers, and tills with no printer set, get the OS dialog. Product names
print in regular weight even when the receipt is set to Bold, so they stay
sharp on thermal paper.

**Printing by itself, or on request.** Settings → Shop → Look & printers →
*After a sale or an edit* (`autoPrint` in `receipt_config`, on by default). *Print
by itself* prints as soon as a sale or edit is saved. *Ask first* sends nothing:
the result says `printSkipped`, which is not a printer failure, so nothing is
queued for reprint. **Print receipt** (F8) on the Sale complete panel then prints
it straight to the receipt printer. A cashier may print only the first copy of
their own sale on their open shift (`receiptPrintRefusal` in `sales.ts`);
another copy needs a supervisor. Verify with
`npx vitest --run tests/manual-printing.test.ts tests/print-and-shift-settings-ui.test.tsx`.

If the printer is offline at sale time the receipt is queued in the
`pending_receipt_reprints` table — see Settings → To review → Reprints.
Close shift doesn't ask about them; they wait there.

## 4. Backups

Run nightly. Either:

- **Schedule:** Open Task Scheduler → Create Basic Task → Daily 23:30 →
  Action `cmd /c cd /d "C:\Users\<user>\AppData\Local\Programs\Counter\resources\app" && npm run backup`. (Adjust the path; the goal is `node scripts/backup.cjs` runs against the installed app's resources.)
- **Manual:** `npm run backup` from a checkout of the repo.

The script uses SQLite's `VACUUM INTO`, which writes a consistent snapshot
even while the app is running. Output goes to
`%USERPROFILE%\CounterBackups\counter-YYYY-MM-DD.db` and rolls a 14-day
window.

**Off-site:** copy the latest `.db` to a USB stick at end of day, take it
home. Without an off-site copy a fire or theft loses everything.

**Health indicator.** After every successful run, `scripts/backup.cjs`
writes `<userData>/last_backup.json` with the timestamp and target dir.
Counter reads this on every boot and shows a banner on the home screen
when the heartbeat is older than 72 hours (warning) or 7 days (danger),
or has never been written at all. The banner is dismissible with
"Remind tomorrow" so it doesn't pester the cashier mid-shift, but it
reappears the next morning.

### Automatic online backup

Every activated, packaged Counter also saves a copy of its whole database
online by itself (`src/main/services/cloudBackup.ts`). There is nothing to set
up at the shop: the address is baked into the app
(`CLOUD_BACKUP_URL`, the `backup` function of the Supabase project
`tlphcclhhwgwhwbeabqh`, "counter" in the vendor's second Supabase account,
which is also the §10 sync store), and the install proves itself with its activation key (§12), which the
function checks against the vendor public key. A copy of the app without a
signed key can store nothing.

- **When:** three minutes after start and then hourly, Counter uploads if the
  last good upload is over 20 hours old; a shift close uploads if it is over an
  hour old. Offline, it fails quietly and tries again within the hour.
- **What:** a consistent snapshot of `counter.db` (SQLite online backup, so
  the till keeps selling), gzipped, sent straight to the private
  `install-backups` bucket. Photos are not included. Over 50 MB compressed is
  refused with a message.
- **Where:** `install-backups/<machine code>.<edition>.<device id>/counter-<time>.db.gz`,
  listed in `backup_installs` and `install_backups`
  (`supabase/migrations/20261207000000_install_backups.sql`). The newest 7 per
  install are kept.
- **Status:** Settings → This computer → About → **Online backup**; the last result is in
  `<userData>/last_cloud_backup.json`. It does not touch the local backup
  heartbeat, so the USB reminder still appears.
- **Off switch:** `COUNTER_CLOUD_BACKUP=0`. Dev runs don't upload unless
  `COUNTER_CLOUD_BACKUP=1`; `COUNTER_CLOUD_BACKUP_URL` points it at a stub.

The snapshot is the whole database: sales, customers, workers and PIN hashes.
It goes to the vendor's Supabase project, so tell each shop it happens.

To restore one: Supabase dashboard → Storage → `install-backups` → the
install's folder (find it by licensee in `backup_installs`), download the
snapshot, gunzip it, and put it in place as `counter.db` the same way as a
local backup (close Counter, move `counter.db`, `-wal` and `-shm` aside first).

Deploy the central side, with the CLI logged in to the account that owns
`tlphcclhhwgwhwbeabqh`: `supabase link --project-ref tlphcclhhwgwhwbeabqh`,
`supabase db push --linked` (no database password needed) and
`supabase functions deploy backup --no-verify-jwt --project-ref tlphcclhhwgwhwbeabqh`.
A Supabase project on the free plan pauses after a week with no requests and
then accepts nothing; check it is active. v0.4.10 shipped pointing at the old
project (`pakfonjgxcnxdkgpuafg`); v0.4.11 moved it.

Verify with `npx vitest --run tests/cloudBackup.test.ts tests/about-update-ui.test.tsx`.

### Automatic snapshot before upgrades

When a new version starts with migrations to apply to an existing database, it
first copies the database to
`<userData>\pre-migration-backups\counter-before-<first migration>-<YYYYMMDD-HHMMSS>.db`
(`src/main/db/preMigrationSnapshot.ts`). `npm run db:migrate` does the same.
The newest three are kept. A brand-new install skips it, since there is nothing
to lose.

This is an **undo file for a bad upgrade**, not a backup: it sits on the same
disk as the live database and does not update the backup heartbeat. If the
snapshot can't be written, the log says so (`pre-migration snapshot FAILED`)
and the app migrates anyway rather than refusing to open the till.

To roll back: close Counter, move `counter.db`, `counter.db-wal` and
`counter.db-shm` aside, copy the snapshot in as `counter.db`, and reinstall the
**previous** version. The newer version would just re-run the same
migrations. Anything recorded after the upgrade is not in the snapshot.

## 5. Money, units, and the SYSTEM worker

- Money is stored as **integer pesewas** (1 cedi = 100 pesewas). Never
  introduce floats.
- Stock is stored in **canonical units** (the smallest sellable unit per
  product). The `product_units` table maps display units (CRATE, PACK,
  BAG_50KG) to canonical via integer factors.
- Product prices are stored per canonical unit, but the product form lets the
  owner type them for **a whole pack** (*Prices are for: A whole pack of N
  pieces*); it divides to per-piece on save, rounded to the nearest pesewa
  (`src/shared/lib/packPricing.ts`). A new unit's price fills in from the
  walk-in price × its factor until typed by hand; the pack the prices were
  typed for keeps the exact pack price. There is no separate *Pack size* field:
  `products.pack_size_units` is saved from the pack the prices were typed for,
  else the biggest unit. Units are shown as *1 CRATE = 24 pieces* ("Pieces in
  one"), not "factor". Verify with
  `npx vitest --run tests/pack-pricing-ui.test.tsx src/shared/lib/packPricing.test.ts`.
- The `SYSTEM` worker is the actor for migration-time inserts and
  reconciliation jobs. It cannot log in; the first-run wizard creates the
  first human OWNER.

## 6. When something breaks

| Symptom                                            | Where to look                              |
|----------------------------------------------------|---------------------------------------------|
| App won't start, crashes immediately               | electron-log: `%APPDATA%\Counter\logs\main.log` |
| "Migration failed: 00xx_*.sql"                     | Same log. The failed migration rolled back, so data is as it was before the upgrade |
| Data missing or wrong right after an upgrade       | Roll back to the pre-migration snapshot (§4) |
| Receipt printer silent                             | Windows print queue + `pending_receipt_reprints` |
| Cashier locked out (5 PIN attempts; an empty PIN doesn't count) | Wait 15 min, or OWNER → Settings → Workers → Reset PIN |
| Stock count off                                    | Run a stocktake; daily summary uses the corrected count |
| Customer balance disagrees with sales              | Audit log viewer (Session 12); auto-reconcile on next boot |
| OWNER PIN forgotten                                | Login screen → "Forgot OWNER PIN?" + recovery code (see §7) |

## 7. Recovering a forgotten OWNER PIN

Counter has no "forgot PIN" path through the regular login flow — that
would defeat the point of PINs. Instead, every OWNER account gets a
**one-time recovery code** when it's first set up, and again whenever it's
regenerated.

### What the recovery code looks like

A 16-character code in four groups, like:

```
H7K3-MXN9-PQR2-VFTW
```

Hyphens and case are ignored when typed. Only letters and digits are used,
and easily-confused characters (`0`, `O`, `1`, `I`, `L`) are excluded.

### Where to get it

- **First-run setup:** the wizard shows the code on the screen immediately
  after you create the OWNER account. There is a checkbox saying *"I have
  written this code down somewhere safe"* — you must tick it to continue.
  This is the ONLY time the code is shown without a PIN reset.
- **From inside the app:** an OWNER signed in can regenerate a fresh code
  any time from Settings → Workers → "Generate new recovery code" (this
  invalidates the old one). Use this if you've lost the original paper or
  if a trusted person who held the code has left.
- **After a successful recovery:** when the code has just been used to
  reset a PIN, a new code is shown on the same screen for you to write
  down. The old code is consumed.

### Where to keep it

The code's whole purpose is to be available when the OWNER PIN is not.
Keep it OUT of the app:

- A locked drawer at the shop or at home.
- A photo on the OWNER's personal phone, in a passworded folder.
- An envelope mailed to a trusted family member.

Do **not** save it on the same PC that runs Counter — if the PC is stolen
or wiped, the code goes with it.

### How to use it

1. On the login screen, click **"Forgot OWNER PIN?"** below the PIN box.
2. Pick the OWNER account from the list. (Workers without a code on file
   are greyed out — those can only be reset by another OWNER.)
3. Type the recovery code. Hyphens and case are ignored.
4. Set a new PIN (4–6 digits) and confirm.
5. **A new recovery code is shown on the next screen.** Write it down —
   the old one is gone.
6. Sign in with the new PIN.

### When the code itself is lost

If both the OWNER PIN and the recovery code are lost, the only paths back
are:

- **Another active OWNER** (if you set up two during onboarding) can
  reset this OWNER's PIN from Settings → Workers → Reset PIN.
- **Restore from a backup** (`%USERPROFILE%\CounterBackups`) where the
  PIN was still known — this loses any data after the backup.

This is why the recommendation in section 4 is to back up nightly AND set
up a second OWNER (e.g. a spouse) at first-run if you have one available.

### What's logged

- `RECOVERY_CODE_GENERATED` — every time a code is created (with trigger:
  `SETUP`, `REGENERATE`, or `POST_RESET`).
- `RECOVERY_CODE_CONSUMED` — every successful PIN reset using a code.

Both end up in the audit log so you can see exactly when the recovery
flow was used.

## 8. Build prerequisites

- Node 20+ (`engines.node` in package.json)
- For Windows builds: Visual Studio 2022 Build Tools with the "Desktop
  development with C++" workload (so node-gyp can rebuild
  better-sqlite3)
- For Mac builds: Xcode Command Line Tools
- For Linux builds: `build-essential`, `libsqlite3-dev`

`electron-builder install-app-deps` runs in `postinstall` and handles the
Electron-ABI rebuild automatically.

## 9. Network access — other devices on the same wi-fi

Counter can serve its full UI over HTTP so a phone or tablet on the same
network can use it through a browser (no app install). The host PC running
Counter is the server; it holds the one database and the receipt printer.
This is **off by default** — the desktop app opens no network socket unless
you ask it to.

### Turning it on

Set environment variables before launching Counter:

| Variable              | Default       | Meaning                                            |
|-----------------------|---------------|----------------------------------------------------|
| `COUNTER_HTTP`        | (unset)       | `1` enables the embedded server.                   |
| `COUNTER_HTTP_HOST`   | `127.0.0.1`   | `0.0.0.0` exposes it to the LAN. Loopback = this PC only. |
| `COUNTER_HTTP_PORT`   | `4317`        | Port to listen on.                                 |
| `COUNTER_HTTPS_KEY`   | (unset)       | Path to a TLS private key (PEM). Enables HTTPS.    |
| `COUNTER_HTTPS_CERT`  | (unset)       | Path to a TLS certificate (PEM). Enables HTTPS.    |

- **This PC only (proof / kiosk):** `COUNTER_HTTP=1` then open
  `http://127.0.0.1:4317` in a browser.
- **LAN (other devices):** `COUNTER_HTTP=1 COUNTER_HTTP_HOST=0.0.0.0`. On
  startup the main log prints every reachable URL, e.g.
  `[http] reachable on LAN at http://192.168.1.20:4317`. Open that on the
  phone. (Log location: §6 — `%APPDATA%\Counter\logs\main.log`.)

### Joining from a phone (QR + counter.local)

When the server is LAN-exposed, the host home screen shows a **QR code** —
the cashier scans it to open the till on a phone/tablet on the same wi-fi,
with no IP to type. The QR encodes the host's IP URL (always resolvable);
the friendly `counter.local` address is shown beneath it.

The host also advertises itself over **mDNS** as `counter.local`, so
`http://counter.local:4317` keeps working even when DHCP hands the host a
new IP. Rename it with `COUNTER_MDNS_NAME` (e.g. `osu` ->
`http://osu.local:4317`) when several Counter hosts share one LAN.

Caveats: some Android browsers don't resolve `.local` names — the QR (IP
URL) is the reliable fallback. A Windows host needs an mDNS responder;
Apple's Bonjour service ships with many printer drivers and is often
already present.

### Security notes (read before exposing on the LAN)

- **Use a trusted private network.** Without TLS, PINs travel unencrypted
  over the wi-fi; the log warns you when you bind to the LAN without a cert.
  Supply `COUNTER_HTTPS_KEY`/`COUNTER_HTTPS_CERT` to encrypt.
- **PIN lockout is per device.** Each browser gets its own device id, so a
  cashier's phone hitting the 5-attempt lockout (§6) does **not** lock that
  worker on the counter PC. An OWNER reset still works for all.
- **Login is rate-limited** to 10 attempts / 5 minutes per device IP to slow
  guessing; further attempts get a "try again later" until the window clears.
- Sessions are independent per device — two people can be signed in as
  different workers at once. Sign-in tokens expire after 2h idle / 12h max,
  and now **survive a host restart** (persisted to the DB in `auth_tokens`),
  so a load-shedding reboot doesn't sign everyone out mid-shift. Expired
  tokens are reaped on boot.

**Tablets** get their own selling layout (both builds): products and cart side by
side, Total and the pay button always on screen, number pads for quantity and
money, one-tap note amounts at checkout, and no pop-up keyboard until search is
tapped. A Bluetooth scanner types into search without tapping it first. Rules in
`docs/design-system.md`, "Tablets". Verify with
`npx vitest --run tests/tablet-selling-ui.test.tsx src/shared/lib/cashSuggestions.test.ts`.

Still **not** built yet (don't promise these): a phone-sized layout beyond the
one-column sale screen, tablet layouts for the back-office screens, and remote
receipt printing. Phones can ring up sales; the receipt prints on the host.

## 10. Multiple shops — sync (LIVE — central store deployed, multi-tenant)

> **Status: built and running, and automatic since v0.4.13.** Every activated,
> packaged till signs itself up and syncs (see "Automatic sign-up" below); the
> shop-side push/pull workers (`src/main/sync/*`) start once it has a login.
> The central store is a live, multi-tenant Supabase project
> (`tlphcclhhwgwhwbeabqh`) with a real client company walled off from every
> other by `company_id` + RLS — see `supabase/migrations/` and
> `supabase/functions/{ingest,catalog,add-shop,bootstrap-company}`. The fuller
> design narrative (including open questions) is still in
> `docs/phase3-network-and-sync.md`.

**The move (v0.4.12).** Until December 2026 the central store was project
`pakfonjgxcnxdkgpuafg` in the vendor's first Supabase account; it was paused
and replaced by `tlphcclhhwgwhwbeabqh` (the second account, which also holds
the online backup, §4). The old project's companies and shops were not copied:
every till signs up afresh (below). Any change of central host clears the
shop's acks and cursors (`resetSyncProgress`, `src/main/sync/config.ts`) so it
sends its whole outbox again and pulls from the start; `ingest` upserts by row
id, so nothing doubles.

### Automatic sign-up (v0.4.13)

Nobody provisions a shop any more. At boot (`src/main/sync/enroll.ts`), a till
with no working login posts its **activation key** (§12), device id and edition
to `supabase/functions/enroll`, which checks the vendor signature as the
backup does and returns a shop id, role and token. Those go into
`device_config` exactly as Settings → This computer → Sync would write them, and the workers
start. Offline or refused, it retries hourly; before activation it waits.

- **Company = licensee.** Installs whose keys name the same licensee (the
  `--licensee` given to `license:mint`) are branches of one company
  (`companies.licensee`). Mint every branch of a business with the identical
  licensee name, and different businesses with different names.
- **Shop id.** A till that was already set up keeps its old shop id if no other
  install holds it; otherwise it gets one from its machine code, edition and
  device id (`QV075AEV-F1A2B3C`). `shops.install_id` binds each shop to one
  install, so no till can take over another's shop. Enrolling again rotates the
  token.
- **HQ.** Everyone joins as `SHOP`. A till that was HQ before keeps HQ if its
  company has none yet. Otherwise the company has no HQ and branches pull no
  catalog until the owner picks one (below).
- **When it runs:** no sync settings, settings on the old project, or on the
  new project without having signed up (v0.4.12 kept tokens the new store never
  issued; flag `device_config.sync_enrolled_at`). A shop set up by hand on any
  other central store is left alone.
- **Off switch:** `COUNTER_SYNC_AUTO=0`. Dev runs don't sign up unless
  `COUNTER_SYNC_AUTO=1`.

Sync sends sales, customers and the rest to the vendor's Supabase project, as
the online backup does; tell each shop.

Verify with `npx vitest --run tests/syncEnroll.test.ts tests/syncStatus.test.ts`.
Deploy with `supabase db push --linked` and
`supabase functions deploy enroll --no-verify-jwt --project-ref tlphcclhhwgwhwbeabqh`.

### Choosing the HQ (v0.4.14)

The central store decides which till is a company's HQ, the one whose products,
prices and suppliers flow down. An OWNER/FOUNDER presses **Settings → This computer → Sync →
Make this branch HQ** on the till where they keep the catalog
(`supabase/functions/hq`, `src/main/sync/hq.ts`; audited `SYNC_MADE_HQ`). The
company's previous HQ becomes a branch. There is no longer a role choice in the
Sync form: a role typed there was only ever local and the central store ignored it.

- **The new HQ sends its whole catalog.** A branch's catalog edits aren't
  captured (migration 0033 gates them on `sync_role = 'HQ'`), so on becoming HQ
  the till queues every supplier, product, unit, tier and promotion. Workers
  aren't queued; only worker edits from then on flow down.
- **Branches start their pull again.** `/catalog` names the HQ it serves
  (`hq`); a branch that sees it change resets its cursor to 0
  (`sync_state.pull_hq`), since the cursor counts the HQ's own outbox seq.
- **Every till checks its role at start-up** (`GET hq`) before the workers
  start, so the old HQ goes back to pulling. Offline, it keeps the role it had.
  The pull worker idles while the till is HQ, so the button needs no restart.
- **A branch's own products stay.** An HQ product with the same SKU or barcode
  as the branch's own (under another id) can't apply; it is skipped and counted
  in `sync_state.pull_skipped`, and the pull carries on. An HQ row whose author
  isn't on the branch applies as the SYSTEM worker's. Products are not merged by
  code; a branch that should sell HQ's list exactly needs its clashing products
  removed by hand.

Verify with `npx vitest --run tests/syncHq.test.ts tests/syncPull.test.ts tests/sync-hq-ui.test.tsx`.
Deploy with `supabase functions deploy hq --no-verify-jwt --project-ref tlphcclhhwgwhwbeabqh`
and the same for `catalog`.

### The model

Each shop stays exactly what it is today: one Counter install, one local
SQLite DB, one receipt printer, serving its own phones/tablets over the LAN
(§9). A shop **never** needs the internet to sell — that's deliberate, because
the line goes down. A background sync worker moves data to and from a central
store whenever a connection is available.

Data flows in two directions with a clear ownership split, which is what keeps
sync conflict-free:

- **Sales, payments, stock moves, breakage, audit — flow UP.** These are
  append-only events; no two shops ever touch the same record, so they merge
  with no conflicts. The central store is the union of every shop's activity.
- **Catalog, prices, suppliers, worker roster — flow DOWN.** The owner
  maintains one master set at HQ; shops receive it. One writer, so again no
  conflicts. You stop re-keying the product list at every shop.

What we will **not** do: make the central database the live system of record
(a shop with no internet could no longer sell), let two shops edit the same
price and try to merge, or wire shops directly to each other. Everything is
hub-and-spoke through the central store.

### Onboarding by hand (still works, rarely needed)

Automatic sign-up covers every licensed install. The two manual paths below
remain for a shop that must sit in a particular company or on another central
store.

**Adding a branch to a company that already has Counter** is self-service, no
SQL, no operator involved:

1. From an already-provisioned branch, an OWNER/FOUNDER opens Settings → This computer → Sync →
   **"Add a new branch"**, types the new branch's shop code, clicks Add.
2. The app asks the central store to mint a sibling shop under *this install's
   own company* (the existing branch's own token proves which company —
   `supabase/functions/add-shop`). The new branch always joins as role `SHOP`
   (never a second `HQ` — that would make the catalog function's "which HQ do I
   serve from" ambiguous).
3. The new shop's `shop_id` / central URL / token are shown **once**, in a
   recovery-code-style panel (copy it down before dismissing).
4. Install Counter on the new branch's PC, run the first-run wizard (§3) for its
   own local OWNER, then paste those three values into *that* install's
   Settings → This computer → Sync and restart. Background sync starts at boot from then on;
   the branch works offline and catches up when it reconnects.

**Bringing on a brand-new client company** (the first branch of a business that
has never used Counter) is operator-only, on purpose — otherwise anyone with a
copy of the app could spin up unlimited companies against the Supabase project
for free:

```
PROVISION_ADMIN_SECRET=<secret> npm run provision:company -- ACME "Acme Drinks Ltd" OSU HQ
```

This hits `supabase/functions/bootstrap-company`, gated by an admin secret set
once via `supabase secrets set PROVISION_ADMIN_SECRET=<random> --project-ref
tlphcclhhwgwhwbeabqh` (never committed; the vendor's copy is in
`~/.counter/provision-admin-secret`, mode 0600, so
`PROVISION_ADMIN_SECRET=$(cat ~/.counter/provision-admin-secret)`). It prints the new company's first
shop's onboarding details the same way — paste them into that first branch's
Settings → This computer → Sync, same as step 4 above. Every subsequent branch for that company
goes through the self-service path.

### Sync health

Like the backup heartbeat (§4), each shop records its last successful sync, and
the home screen shows a banner when sync goes stale (warning after 24h, danger
after 72h). The central side tracks each shop's last-seen and watches for gaps
in the per-shop sequence numbers — a gap means data went missing in transit,
which is itself worth investigating (same anti-shrinkage instinct as the rest of
the app).

### Security — including multi-tenant isolation

Shop-to-central traffic runs over real HTTPS to the central host (Supabase has a
proper certificate), so the LAN self-signed-cert problem in §9 never arises for
data leaving the building. Each shop authenticates with its own revocable
bearer token (only its sha256 hash is stored centrally), and the central store
never dials into shops — every connection starts from the shop side.

Counter is **multi-tenant**: multiple separate client companies share the one
central project, and none can see another's data. A token resolves to
`(company_id, shop_id)` server-side — a shop can never assert which company it
belongs to, only prove it via its own token — and the Edge Functions (`ingest`,
`catalog`, `add-shop`) stamp/scope every row by that resolved `company_id`.
Row-Level Security is on for every central table with no policies, so even the
Supabase auto-REST API can't read anything; only the service-role Edge
Functions touch these tables.

### Consolidated reporting

The central store (Postgres, on Supabase) is where the owner sees everything at
once: revenue by shop, stock by shop, cross-shop audit — scoped to one company
at a time (`sales_central` view and friends). Each shop's own local reports keep
working offline, unchanged.

### Not yet decided (see the design doc)

Whether customers and the worker roster are owned per-shop or centrally (this
affects credit and logins across shops), and how inter-shop stock transfers are
recorded. These are open questions in `docs/phase3-network-and-sync.md`, not
settled plans. (Central hosting itself is decided: Supabase, project
`tlphcclhhwgwhwbeabqh`.)

## 11. VAT — the two build variants

Counter ships as **two binaries from one `main` branch**: a **no-VAT** build and a
**VAT** build. There is no separate VAT branch — VAT is gated by a build-time flag,
so every feature lands once and flows into both. The only runtime difference is
whether VAT is charged/recorded.

Which one a shop installs depends on VAT registration. Ghana raised the mandatory
registration threshold to **GH¢750,000** turnover (1 Jan 2026), so a small shop
below it runs the no-VAT build; a registered shop runs the VAT build.

### The flag

`COUNTER_VAT=1` at **build time** selects the VAT build. `vite.config.mts` injects
it as the compile-time constant `__COUNTER_VAT__`; `src/shared/lib/vat.ts` exposes
it as `VAT_ENABLED`. Dead VAT branches tree-shake out of the no-VAT bundle. Build
with the `dist:*:vat` scripts (§2). It is **not** a runtime toggle — a shop can't
flip VAT on in Settings; you install the matching binary.

### The law (VAT Act 2025 / Act 1151, effective 1 Jan 2026)

- VAT **15%** + NHIL **2.5%** + GETFund **2.5%**, all on the **same base** (no
  cascading). The COVID-19 Health Recovery Levy is **abolished**. Combined effective
  rate **20%**.
- Prices are **VAT-inclusive** (Ghana law for consumer prices). The customer total
  is **identical** to the no-VAT build; the tax is **extracted** out of the inclusive
  total for the receipt and records. From an inclusive total `T`:
  base = `round(T / 1.20)`, then VAT/NHIL/GETFund off the base, with VAT absorbing
  the rounding residual so `taxable + vat + nhil + getfund == total` exactly.
- All integer pesewas (§5). Rates live in `src/shared/lib/vat.ts` — change them
  there if the law changes again. VFRS (flat-rate scheme) is not built; it would go
  behind the same module.

### What changes in the VAT build

- `sales` carries `taxable_pesewas / vat_pesewas / nhil_pesewas / getfund_pesewas`
  (migration `0037_vat.sql`). These columns exist in **both** builds — the no-VAT
  build just always writes 0, so the schema never diverges. Written in
  `completeSaleCore` (`src/main/services/sales.ts`).
- Receipts print a VAT block (`TOTAL includes VAT`, the three levy lines, and the
  shop's VAT reg number) — `src/shared/lib/receipt.ts` and the on-screen
  `ReceiptBody`. Suppressed entirely when the components are 0.
- Settings → Receipt gains a **VAT registration number** field (stored in
  `device_config` via `receiptConfig.ts`), shown only in the VAT build.
- The checkout screens show an "incl. VAT" line; the total is unchanged.
- Reports → Money → Taxes shows output tax, input tax and what is owed. In the no-VAT
  build the tax reports show no input tax, credit or payable, and the page
  only records and lists tax payments.

### Verifying

`npx vitest --run tests/vat-input-tax.test.ts tests/taxes-tab-ui.test.tsx`, run with and
without `COUNTER_VAT=1`, covers the Taxes figures and page in both builds.
`COUNTER_VAT=1 npm run test -- tests/vat-sale.test.ts` exercises a real VAT sale
(DB row + receipt); `src/shared/lib/vat.test.ts` proves the pesewa rounding identity.
The default `npm test` runs the suite with VAT off (the VAT integration test
self-skips), so the no-VAT receipt assertions stay valid.

> Note for contributors: tests open `better-sqlite3` under plain Node, but
> `postinstall` rebuilds it for the Electron ABI. If the DB-backed tests fail with
> `NODE_MODULE_VERSION`, run `npm rebuild better-sqlite3` to test, then
> `npx electron-builder install-app-deps` to restore the Electron build before
> `npm run dev`.

## 12. Activation keys

Counter requires a **one-time activation key** on first run. The key is
machine-bound, perpetual, and verified entirely offline — a shop with no
internet can still activate.

### How it works

An activation key is an **Ed25519 signature over a small payload** (version,
issue date, machine hash, licensee name), base32-encoded. The vendor holds the
private key; every build ships only the public key (`PUBLIC_KEY_B64` in
`src/main/services/activation.ts`). Nobody can mint a key from anything in the
shipped app — that's the whole reason for asymmetric crypto here rather than a
shared secret.

The cost is length: a 64-byte signature can't be shrunk, so keys are ~150
characters and are **pasted** (WhatsApp, email), not typed. Dashes, line breaks
and case are all ignored on input.

### Issuing a key (vendor side)

Once, ever — create the signing keypair:

```bash
npm run license:keygen
```

It writes `~/.counter/license-ed25519.key` (mode 0600) and prints the public key
to paste into `activation.ts`. **Back this file up and never commit it.**
Regenerating it invalidates every key you have ever issued.

Then, per shop:

```bash
npm run license:mint -- --licensee "Osu Drinks Ltd" --machine QV07-5AEV-7A18-HTBA
```

The machine code comes from the shop — see below. Send the printed key back.

### Activating (shop side)

1. Install Counter and launch it. Because no key is on file, the **activation
   screen** appears before the first-run owner wizard (§3).
2. The screen shows a **machine code** in the same shape as a recovery code
   (`QV07-5AEV-7A18-HTBA`). The shop sends it to you by WhatsApp/SMS. It's a
   truncated hash of an OS-level machine id — it carries no sales, customer or
   worker data.
3. You mint a key and send it back; they paste it and click Activate.
4. Counter proceeds to the owner wizard as normal. Activation is once per PC.

### The machine fingerprint

`src/main/services/machineId.ts` reads an OS-level install id — `MachineGuid`
on Windows, `IOPlatformUUID` on macOS, `/etc/machine-id` on Linux — and hashes
it. Deliberately **not** the `device_id` from `db/deviceId.ts`: that one lives
inside counter.db and travels with the database on purpose, which is exactly
wrong for binding a licence to a PC. If no OS id can be read, a random id is
persisted in userData as a fallback (weaker — wiping userData re-rolls it).

### Policy: grace, then read-only

| Moment | Behaviour |
|---|---|
| First run, no key on file | **Blocks** — activation screen, and the `sale:complete` channel refuses (so a LAN phone can't ring one up past the desktop gate) |
| Activation, key invalid or for another PC | **Rejected**, logged as `ACTIVATION_REJECTED` |
| Key stops validating, day 0–7 | **GRACE** — countdown banner, till fully functional |
| Key stops validating, day 7+ | **RESTRICTED** — read-only: no new sales |
| Mismatch we can't trust | **INCONCLUSIVE** — warns, never escalates (see below) |

Read-only is deliberately narrow. It takes away exactly one thing: ringing up a
**new sale**. Shift close, reports, export, stock and re-activation all keep
working, so a shop under enforcement can still finish its day and get its books
out — pressured, never trapped. `GRACE_DAYS` is in `activation.ts`.

The countdown runs from when the mismatch was **first observed**
(`activation_mismatch_since` in `device_config`), not from each boot, so
restarting the app doesn't buy another week. It's cleared whenever the key
validates again — a DB copied to a second PC and then run back on the original
returns to `OK`.

**Enforcement lives at the IPC boundary** (`assertSalesAllowed`, called from the
`SALE_COMPLETE` handler), not in the renderer. LAN phones ring up sales through
that same channel over HTTP, so a UI-only check would leave the transport open.
The renderer checks too, but only so the cashier gets a readable explanation and
the machine code instead of a failure at the end of a rung-up cart.

### Why INCONCLUSIVE exists

A mismatch is only enforced when the evidence is trustworthy. Two cases warn
forever and never escalate:

- **A fallback fingerprint on either side.** If the OS machine id couldn't be
  read — a wedged `reg` on a loaded Windows box, say — `machineId.ts` falls back
  to a random id persisted in userData. Then we cannot tell "different PC" from
  "couldn't read this PC", and punishing the second would take a legitimate till
  read-only for a transient failure. So enforcement requires `source === 'os'`
  at *both* activation time (`activation_machine_source`) and now.
- **A bad signature.** That's exactly what rotating `PUBLIC_KEY_B64` in a future
  build would look like on every existing install. Enforcing it would restrict
  every shop at once on upgrade.

Both are covered by tests. If you ever loosen this, understand that you are
trading a shrinkage control for the risk of bricking tills you can't reach.

### What's logged

- `ACTIVATION_ACTIVATED` — licensee, issue date, machine code.
- `ACTIVATION_REJECTED` — failure reason and the machine code that was refused.
- `ACTIVATION_MACHINE_MISMATCH` — written once per boot, carrying the state
  (`GRACE` / `RESTRICTED` / `INCONCLUSIVE`), days left, the code the key was
  activated on, the code the PC reports now, and how confidently that code was
  read.

### Verifying

```bash
npx vitest --run tests/activation.test.ts
```

Covers the base32/payload round-trips, signature forgery, tampering, wrong-PC
rejection, the grace→read-only transition (with an injected clock), and every
path that must NOT escalate. The happy-path key in that file is a
committed test vector minted against a fixed synthetic machine — the public key
never rotates, so it stays valid without the private key being present.

> Note: the `Counters` decoy build (`electron-builder.counters.cjs`) is a
> separate app identity with its own database, so it needs **its own**
> activation key for whatever PC it runs on.

## 13. Counter Friendly — the illustrated build

A third binary from the same `main` branch, for shops whose staff find the
keyboard-first till hard to read. Same sales, payment, stock, permission, audit
and activation rules; only the renderer changes. No database migrations, no IPC
changes.

### The flag

`COUNTER_FRIENDLY=1` at **build time** → Vite injects `__COUNTER_FRIENDLY__` →
`FRIENDLY_UI_ENABLED` in `src/shared/lib/buildFlags.ts`. `main.tsx` stamps
`<html data-ui="friendly">` for the larger focus ring. Like VAT it is not a
runtime toggle, and the standard bundle tree-shakes the Friendly screens out.
`electron-builder.friendly.cjs` gives it its own appId (`com.counter.pos.friendly`)
and name, so it has its **own userData dir, database and activation key**. It is
no-VAT only for now.

```bash
npm run dev:friendly      # renderer on :5175
npm run build:friendly    # dist/ for the LAN preview (scripts/serve-lan.ts)
```

### What it changes

- **Home** is the same as the standard build's (§14), in Friendly's wording.
- **Sign in / open shift / close shift**: "Choose your name", "Enter your PIN",
  "Count the money in the drawer. Enter the amount." with an on-screen
  `NumberPad` that never takes focus from the field, so taps and typing mix.
- **Selling**: bigger search, names and units; 48px quantity buttons; a large
  Total; the keys are listed behind **Help** (F1) in the header, and on a PC
  the search side and the cart scroll separately;
  **Take payment** opens the touch checkout on every device (hybrid PCs),
  while F4/F5/F6, Split payment and F2 stay visible. The checkout shows **Total**,
  **Money received**, **Change to give**, and answers to F4/F5/F6/F2/Esc.
- **Header**: before a shift is open, a large **Home** button with a house picture
  (inside the app frame, §14, the sidebar has Home); screens that return elsewhere pass `backLabel` (e.g. *Back to
  customers*, *Back to open shift*). F9 unchanged.

Illustrations are local SVGs in `src/renderer/assets/illustrations/`, inlined by
`TaskIllustration` so they work offline and follow the theme (palette in
`styles/index.css` under `.task-illustration`). Always pair one with words.

**Real artwork instead of line drawings.** `TaskIllustration` also looks in
`src/renderer/assets/illustrations/raster/`. A file named after an illustration
(`sell.webp`, `receive-stock.png` — `.webp`/`.png`/`.jpg`/`.avif`) is rendered as
an `<img>` in place of that SVG; names with no file there keep their line drawing,
so the set can be replaced one picture at a time and a picture is backed out by
deleting it. The glob is behind `FRIENDLY_UI_ENABLED`, so the standard and VAT
bundles ship none of those bytes.

The trade is that a raster picture **cannot follow the theme** the way an inlined
SVG does — it keeps its own colours on every theme, and gets
the round accent backdrop (`[data-art='photo']` in `styles/index.css`) that the
SVGs draw for themselves. Art must be **square, 256px or larger** (drawn at
32–120 CSS px on 2× screens, masked to a circle), readable at 40px, one subject,
no text in the picture, and small — everything here ships inside the installer
and must work with no internet, so keep each under ~40 KB. The contract is
restated for whoever draws them in that directory's `README.md`.

### Shared fixes (both builds)

- A synchronous lock in `SaleScreen` stops a double tap / F2 from posting the same
  cart twice before React re-renders.
- A refused split payment keeps the split dialog open with every tender intact.

### Verifying

`npx vitest --run tests/friendly-ui.test.tsx` — Home's main actions, Continue sale, number pad, mixed tap/keyboard sign-in, Home/Back labels, checkout
wording, one sale per repeated tap, and inputs kept after a refused sale or split.
Not yet done: the staff walkthrough (sign in, sell, take payment, go home, find
stock counting, close shift) without coaching.


### Friendly upgrades: payment, installation, and recovery

Friendly uses one illustrated checkout: Take payment / F4 opens Cash, F5 opens
MoMo, F6 opens Pay later. Only the top dialog receives shortcuts. Escape returns
to the previous dialog or cart; it cannot clear the sale underneath. While saving,
controls and navigation are locked. Failed responses preserve entries; a transport
failure asks staff to check Recent sales before retrying because the save outcome
may be unknown. The app never retries a sale automatically.

The completion panel retains change and printer status until **Next sale**. Print
receipt retries printing without recording another sale. Split payment uses
labelled payment cards and shows the amount remaining.

Development and builds:

```bash
npm run dev:friendly
npm run build:friendly
npm run dist:win:friendly       # run on Windows or use release CI
npm run dist:mac:friendly
npm run dist:linux:friendly
```

On Windows, install `release/<version>/Counter-Friendly-Setup-<version>-x64.exe`
and launch **Counter Friendly**. Its database is
`%APPDATA%\Counter Friendly\counter.db`; standard Counter is independent. The
packaged app runs first-time setup for its own installation. Development runs
don't rename the app, so `dev:friendly` opens the same dev database as
`npm run dev` — do not run two development variants concurrently.
No existing Counter data is automatically imported.

Back up Friendly explicitly from a checkout:

```bash
npm run backup -- --variant friendly
npm run backup -- --variant friendly --keep 30 "D:\CounterFriendlyBackups"
```

The default destination is `~/CounterFriendlyBackups`; standard Counter keeps
`~/CounterBackups`. Friendly's automatic shift-close backup uses the same Friendly
default unless Settings selects another directory. Assign distinct custom backup
folders to each installation. Scheduled jobs must include `--variant friendly`.

To recover, close Counter Friendly, retain a copy of its current data folder,
and copy a known-good Friendly backup to that folder as `counter.db`. Move any
old `counter.db-wal` and `counter.db-shm` files into the retained copy before
reopening. Restore the matching photo archive into the `photos` subdirectory if
needed. On macOS the data folder is
`~/Library/Application Support/Counter Friendly`; on Linux it is
`${XDG_CONFIG_HOME:-~/.config}/Counter Friendly`. Restore only a Friendly backup
to this installation; data recorded after the snapshot will not be present.

## 14. Look and feel — the Harbour design system

The UI follows **Harbour** (`docs/design-system.md`): three themes (light,
dark, high contrast, plus "System"), Geist and Geist Mono, a fluid type scale
and one sea-teal accent. Counter Friendly swaps the fonts for Atkinson
Hyperlegible. Tokens live in `src/renderer/styles/index.css`; add a colour to
every theme block or `tests/theme-tokens.test.ts` fails, and the same test
fails any text/background pairing under WCAG AA (4.5:1). Keep every F-key and
each screen's primary action where it is: the redesign must not retrain staff.

Build screens from the shared components in `src/renderer/components/ui/`
(Button, Dialog, Sheet, Badge, Card, Table, Field, Input, NativeSelect,
Segmented, NavTab). Raw `<button>`s are only for clickable rows and tiles.
The Dialog keeps the till's keyboard rules — topmost-only Escape and F-keys,
a busy lock, focus return — and `tests/ui-components.test.tsx` holds it to
them. A dialog opened on top of another must render inside the other's
`DialogContent`; see "Dialog rules" in the design doc.

The sale screen's **quick picks** — the eight best sellers at this shop over
30 days, by units, as tiles added with Alt+1 … Alt+8 — come from
`topSellingProducts()` in `src/main/services/sales.ts` over
`product:top-sellers`. They are fetched once per shift, so positions don't
move mid-shift; a shop with no sales shows no strip.

**The app frame** (`components/AppShell.tsx`, both builds). Once a shift is
open, every screen sits beside a sidebar: the everyday screens, Stock, Manage,
and **More** (staff use, paper receipts, and the approval screens by role), with
Close shift pinned at the bottom. On the sale screen it is a rail of icons;
below 1024px it opens from the top bar's menu button. Key chips show on Home
only, since the F-keys navigate from there; elsewhere it shows F9 for Home. A
screen that is saving, or holds typed work, calls `useNavGuard`
(`store/shell.ts`): a sale being saved locks the sidebar, and an unsent delivery
asks before leaving. Add a screen to `navGroups()` with its role gate.

**Home** (`components/HomeMenu.tsx`, both builds): a big Sell button (*Continue
sale* while the cart has items), four shortcuts, **Waiting for you**, and the
phone QR card. `waitingItems()` lists orders, approvals, differences, staff
actions and bills by role; a cashier sees their own requests. It says *Nothing
is waiting* only once every count has arrived. No sales figures or customer
analytics here (§20). Verify both with
`npx vitest --run tests/app-shell-ui.test.tsx`.

Motion is CSS only and never makes the cashier wait: a new screen fades in
after it is already taking keys, dialogs animate in but close instantly, and
`prefers-reduced-motion` switches it all off ("Motion rules" in the design
doc; `tests/motion.test.tsx`).

## 15. Correcting a sale, and where refunds go

Ways to fix a sale that's already been rung, all append-only:

| Situation | Path | Money |
|---|---|---|
| Missed items | Ring them as a **new sale** (cashier) | Paid like any sale. (The cashier's old **Correct** button is gone; `correctSale` stays in main, unused by the UI.) |
| Wrong sale, customer changed mind | **Void** — a cashier's is a request a supervisor approves | A void always gives the sale's cash back: from the requester's own drawer (or the sale's, for a senior with no shift) when it takes effect, and that drawer can't close until then. Pay-later comes off the customer's account; nothing is asked. |
| Some items come back | **Customer return** (supervisor PIN) | Cash refunds come out of the current drawer. |

**Supervisors, owners and founders act directly** (`src/main/services/directActions.ts`).
For them, **Void** and **Receive stock** take effect at once: no request waits, no
second person. Each is still recorded as its usual request, approved in the same
step by the person who entered it (audit `direct: true`). An owner or founder voids
without typing a reason (recorded as "Voided by owner"); supervisors and cashiers
still give one.

**Edit** (Recent sales → Edit; `editSale` in `correctSale.ts`) opens the sale on
the sale screen, like Duplicate, but with the sale's own prices and an *Editing
sale #…* banner (`useCart.editing`). The cart is changed as usual; a removed item
stays listed with **Put back**; channel, customer, discount and payment buttons
are hidden, and F2 / **Save changes** opens `EditSaleSaveDialog`
(`components/EditSaleModal.tsx`): was / now / difference, how an increase is paid,
the reason. Seniors change anything, including a line's price. **Cashiers** (any
non-senior role) edit only their own sales from their own open shift, and only
quantities: no search, no new items, no unit swap, no price (the cart store and
main both refuse), with a reason. Owners and founders give no reason. Like
Correct, it voids the original and rings the edited sale in its place. When the total goes down, the difference comes off what the
customer owes on account first, then as cash from the sale's drawer. MoMo and bank
money isn't refunded here; void those instead. A cost change over 50% on a direct
delivery still asks for a confirm, and opening stock stays owner-only. A
**supervisor's** direct void, edit or delivery, and a **cashier's** edit, goes on
the owner's list, Home → **Staff actions** (`senior_direct_actions`, migration
0058), until an owner or founder marks it checked (audited `DIRECT_ACTION_CHECKED`;
checking changes nothing in the books). An owner's own actions aren't listed.
Cashiers keep the request flow for voids.

**Setting a price.** On the sale screen a supervisor, owner or founder clicks a
cart line's price and types another, up or down, with no reason asked (Enter
keeps it, Esc cancels, blank goes back to the catalog price). The line is marked
*price changed*; tiers and channel changes leave it alone. It reaches
`completeSaleCore` as `priceSet`, which charges it as typed, skipping tiers,
customer prices and the catalog floor, and refuses it from anyone else. The
catalog price is still snapshotted (`list_price_pesewas`). A price that differs
is audited as `SALE_PRICE_SET`, and a supervisor's goes on the owner's list
(`SALE_PRICE`, signed difference against the catalog). Cashiers still lower a
price only through the discount.

Every cash refund is a `cash_refunds` row (migration 0056) naming the drawer it
left. A sale's cash stays counted in the drawer that took it; the refund is
subtracted from the drawer that paid it (`src/main/services/drawerCash.ts`,
used by shift close, cash drops, "Cash in tills" and the position report). So a
refund for a sale from an earlier shift, or from another till, doesn't show as a
shortage on the wrong cashier.

A customer paying a debt in cash puts it in a drawer too. The main process picks
the shift (`shiftForCustomerCash` in `tillCash.ts`): the worker's own, else the one
open shift, so an owner taking the money at the cashier's till is covered. With
several open and none their own, it is refused. Before this fix (v0.4.17 and
earlier) these payments named no shift, and the cashier looked over at close.

Once the books run (§18), a till counted short or over at close is posted to them
(`postShiftVarianceIfActive` in `ledger.ts`, *Cash over or short*), so the till's
balance and the profit follow the count. If the owner counted that till in Reports
during the shift, only what still differs is posted. An uncounted close (§23)
posts nothing. An opening count that doesn't match the books isn't posted either;
the owner settles that by counting the account. Verify with
`npx vitest --run tests/tillCashGaps.test.ts`.

Revenue and margin in the daily summary, Overview, Sales and Margin reports are
**net of customer returns**, dated the day of the return. The daily summary shows
the returns and the cash paid back. Profit before the books start (§18) is net of
them the same way (`legacyAccrual`, `tests/legacy-profit-returns.test.ts`). Refunds used to be recorded as cash drops
(notes `customer-refund:…`); those old rows stay as they were.

**Stock and returns guards** (`docs/reviews/2026-09-20-restock-and-return-safety.md`).
A sale can't take recorded stock below zero unless the cashier ticks **Restock
not recorded yet** (goods are here, the delivery isn't entered); it's per sale,
audited as `SALE_UNRECORDED_STOCK`, and Edit offers the same box in its save
window when the edit needs more pieces than the sale already had. An edit that
needs no more is never asked: those goods already left (`alreadyTaken`). A return
names its original sale (`returnLimits.ts`): it can't return more of a product
than was sold or refund more than is left on the sale; a receipt-less return is
an explicit, audited exception. Migration 0055 lets valuation go negative until
the late delivery is entered.

**Finding an old sale.** Recent sales (Home → Recent sales) searches every sale
in the shop, not just the newest. The search box takes a receipt number (with or
without `#`), a customer's name or phone (`024…` finds `+23324…`), or a product's
name, SKU or barcode. Filters: from/to dates (local days, both included, with
Today / Yesterday / Last 7 days / All dates), worker, payment (MoMo covers every
network; a split sale matches on any tender), status (not voided / void pending /
voided) and exact total. It shows 50 at a time with **Load more**, up to 1,000.
The filtering runs in main (`searchSales` in `src/main/services/voids.ts`, over
`sale:list-recent`), so LAN phones get the same search. Migration 0059 indexes
`sales(created_at)` for it. Void, Edit, Print and Duplicate work on any sale
found, under the same role rules. Verify with
`npx vitest --run tests/saleSearch.test.ts tests/recent-sales-search-ui.test.tsx`.

Verify with `npx vitest --run tests/correctSale.test.ts tests/cash-refunds.test.ts tests/queuedVoids.test.ts tests/deferred-restock.test.ts tests/directActions.test.ts tests/direct-actions-ui.test.tsx tests/edit-sale-ui.test.tsx tests/sale-price-ui.test.tsx`.

## 16. Version and updates

Settings → This computer → **About** shows which edition and version this till runs. Twice a
day (first check 20 s after start), the main process asks GitHub for the latest
release (`src/main/services/updateCheck.ts`). The request carries nothing about
the shop, only `User-Agent: Counter/<version>`. The answer is kept in
`<userData>/last_update_check.json`, so an offline till still shows the last
one. Set `COUNTER_UPDATE_CHECK=0` to switch the check off.

### Automatic updates (Windows and Linux)

On Windows (the NSIS install) and Linux (the AppImage), Counter updates itself
(`src/main/services/autoUpdate.ts`, electron-updater):

- A minute after start and every 4 hours, it checks this repo's latest GitHub
  **release** and downloads a newer one in the background. The download is
  checked against the sha512 in the release's channel file.
- It **installs only when no shift is open on any till** (desk or phone),
  checking every 5 minutes, then restarts by itself. A till that starts with an
  update waiting and no shift open installs it within a minute. An ordinary quit
  never installs. The pre-migration snapshot (§4) is still taken.
- Each edition has its **own channel file** (`friendly.yml` /
  `friendly-linux.yml` for Counter Friendly; `publish.channel` in
  `electron-builder.*.cjs`), so a till never moves to another edition. CI
  uploads the channel file and `.blockmap` with each installer.
- Settings → This computer → About: **Install updates automatically** (on by default;
  OWNER/FOUNDER, audited `AUTO_UPDATE_SETTINGS_CHANGED`), progress, and
  **Install now and restart** for a downloaded update (shop PC only; refused
  while a shift is open). The audit log records `UPDATE_DOWNLOADED` and
  `UPDATE_INSTALLING`.
- `COUNTER_AUTO_UPDATE=0` (or `COUNTER_UPDATE_CHECK=0`) turns it off for the
  install. Dev runs never update.

Installers are unsigned, so `win.publisherName` is deliberately **not set**:
with it, electron-updater rejects any installer not code-signed by that name.
Set it again once the Windows build is signed.

**macOS doesn't update itself**: an app must be code-signed (Apple Developer
ID) to replace itself, and Counter isn't. Macs keep the notice below.

**Every published release reaches every online Windows/Linux shop within
hours.** Test an installer on one PC (a workflow-dispatch build, §2a) before
tagging. Drafts and pre-releases are ignored. To stop a bad release spreading,
delete it (or publish a fixed higher version); tills that already installed it
roll back with the pre-migration snapshot.

### The notice, and updating by hand

When a newer release exists, owners, founders and supervisors see a notice on
Home ("Remind tomorrow" hides it for a day, per version). Where the till updates
itself it says so; otherwise About lists the steps and the exact installer for
this edition and computer. **Download page** opens the GitHub release on the
shop PC only; a phone on the LAN can't make the host open a browser.

To update by hand: close the day, back up and copy the backup to a USB stick,
close Counter, run the installer for the **same edition** over the old one, and
reopen. The data folder isn't touched, and Counter snapshots the database
before applying new migrations (§4). A different edition installs as a separate
app with its own empty database.

Verify with `npx vitest --run tests/auto-update.test.ts tests/about-update-ui.test.tsx`.

## 17. Kept and free — what the owner can actually spend

Reports → Money → Summary answers the owner's questions in everyday words
(`MoneySummary.tsx`): *How much can I spend?*, *Did the shop make a profit?*, *What
is the shop worth to me?*, *Who do I have to pay?* and *How much profit has stayed in
the shop?* Each card is one sentence and a sum that adds up down the page, with a
short explanation under a figure that needs one. **Keep accounting words off these
screens** (equity, COGS, receivables, reconcile): account names come from
`src/renderer/lib/moneyWords.ts`, and a test fails if they creep back. The CSV keeps
the accounting names, for an accountant. The other Money pages use the same words and
open the entries behind a figure (*See entries*).

A sale with a void waiting for approval still counts everywhere; approving it takes the
sale out of every figure. The Summary and What it's worth say how many are waiting and
their value (`waitingVoids`). Under Risks, taking mostly cash is never a warning; taking
mostly one MoMo network or bank is.

"Spend" and "stayed in the shop" come from the kept-and-free figures, as of the last
day of the chosen dates and from the day the books started (§18); before that the card
only points there.

- **Profit kept** = profit since the cutover − what the owner took out. It includes
  money tied up in stock and in credit customers owe.
- **Free cash** = money in every till, safe, bank and MoMo account − overdue bills −
  bills with no due date − tax collected but not yet paid (VAT build) − bills due in
  the next 7 or 30 days. Money in an account that hasn't been counted recently (till
  1 day, others 7) is still counted, with a note.

Computed in `getManagementBalanceSheet` (`keptAndFree`,
`src/main/services/managementReports.ts`), using the same bill list as the
Obligations tab (`openObligationRows`).

**Settings → Shop → Payments** has one switch: *This shop pays and gets paid through a
bank* (`device_config.bank_in_use`, on unless switched off; OWNER/FOUNDER only,
audited as `PAYMENT_SETTINGS_CHANGED`). Off hides Bank transfer from checkout,
sale corrections, customer, supplier and tax payments and paper receipts, and drops
an **empty** bank account from the owner reports. A bank account that still holds
money is always counted. It is a preference, not a control: main never refuses a
bank transfer, and past ones stay in the records.

Verify with `npx vitest --run tests/ownerManagementPack.test.ts tests/paymentSettings.test.ts tests/kept-and-free-ui.test.tsx`.

## 18. Starting the books (the ledger cutover)

Counter's management ledger only runs once the shop's books are **started**.
Before that, profit comes from recorded takings and the cash, stock and
position figures are labelled estimates. Starting writes one opening journal
(money, stock, debts) balanced against opening-balance equity, and every sale,
payment and stock move posts to the books from then on.

**A new shop** starts them in first-run setup (§3), straight after the recovery
code: *Start the shop's books* asks whether the shop banks and how much money is
in each place. Counter refuses if the shop already has sales, stock, shifts,
expenses or customer/supplier balances (`tradingHistory`, `startBooksForNewShop`
in `src/main/services/ledger.ts`). "Not now" skips it; the guided panel below
still works later, and needs no sealed day or stocktake until the shop trades.

**A shop that already trades** uses Reports → Money → *Start the books*, a page
of its own (`StartTheBooksView.tsx`) in three steps:

1. **Get ready** lists what stands in the way, with the fix: every shift closed
   (the owner's own too — Reports is reachable without a shift from the
   open-shift screen, Management access → Reports), the day before sealed (a
   button), a stocktake within 30 days. It warns when switched-off products
   still hold stock, which is left out.
2. **Count the money** in each place. A mistyped amount ("0q") is an error, not
   zero.
3. **Check and start** shows the sum that makes the owner's stake, and takes the
   owner's PIN beside the button. Loans, deposits and equipment can be added.

What has been typed survives the five-minute Reports lock (`store/booksDraft.ts`,
in memory, never the PIN).

Counter fills in, **locked**, everything it has records for: stock at cost, what
customers owe, what the shop owes suppliers, unpaid bills and customer credit
(`suggestedOpeningBalances`, `openingDebtsFromRecords`). Main refuses any other
figure (`OPENING_INVENTORY_MISMATCH`, `OPENING_DEBT_MISMATCH`): fix the
customer's or supplier's account instead. Recorded loans are filled in but can
be changed. Debts are read as they stand **now**, because the money is counted
now; a payment made that morning is then in both. For the same reason a start
date in the future is refused (`START_DATE_IN_FUTURE`).

Start on a morning before the first shift. A day that already had sales,
deliveries or a stocktake that found a difference is refused
(`TRADED_BEFORE_START`) because those would never reach the books — start the
next day instead. So do the stocktake the evening before.

Before the books start, the Money page doesn't show cash, a cash forecast or a
balance for any money account, since Counter doesn't know them.

Opening Stock entered after the books start posts as stock the owner brought
in (Dr inventory, Cr opening-balance equity — `postOpeningStockIfActive`), not
as profit.

Verify with `npx vitest --run tests/startTheBooks.test.ts tests/start-the-books-ui.test.tsx tests/ownerManagementPack.test.ts`.

## 19. Shops that don't sell drinks

Counter began in a beverage shop and now also runs provisions, hardware and
cosmetics shops. Nothing about money, stock or the books differs between them;
what differs is the starter categories and whether empties show.

**The shop type** is picked in first-run setup (*What does your shop sell?*) and
changed in Settings → Shop → **Shop type** (OWNER/FOUNDER, audited as
`BUSINESS_SETTINGS_CHANGED`). It's stored in `device_config.business_profile`;
an install with none is a drinks shop, so existing shops see no change. The
profiles and their starter categories live in
`src/shared/lib/businessProfile.ts`. The screens use the same words in every shop,
drinks shops included: "Sell items", "Find an item", "Staff use" (`useVocabulary()`
in `src/renderer/store/business.ts`); don't write "drink" on a screen. Unlike VAT and Friendly
this is a runtime setting, not a build: one installer serves every kind of shop.

**Categories** are the shop's own list (`product_categories`, migration 0057),
managed in Settings → Shop → Shop type or from the product form (*New category…*).
Products store the code (`NAILS_SCREWS`); the label is free to change. Hiding a
category only takes it off the product form. Migration 0057 rebuilt `products`
to drop the old beverage-only `CHECK`; there is deliberately no foreign key to
`product_categories`, so a catalog row from HQ or an import with a code this
shop hasn't added still lands and shows under a readable name.

**Empties** (`device_config.empties_in_use`, defaulting to on for drinks shops
only) show or hide the returnable/deposit fields on products. A product that
already has a deposit always shows it. It is a preference: main never refuses a
returnable product.

**Price lists** (`device_config.price_lists_in_use`, Settings → Shop → Shop type →
*We sell at different prices to wholesale or route customers*). Off: the product
form shows one **Selling price** (wholesale and route follow it), and the sale
screen's Walk-in / Wholesale / Route switch and a customer's preferred price list
are hidden. Unset, it is on only if some product already has a wholesale or route
price different from walk-in, or a customer prefers one (`shopUsesPriceLists`),
so existing shops see no change. A preference: main never refuses a wholesale
sale, and a cart that already carries another list keeps its switch.

Not done yet: categories don't sync down from HQ as a list (the codes on
products do), the Friendly pictures are still bottles and crates, and the
walk-in / wholesale / route price names are fixed.

Verify with `npx vitest --run tests/businessProfile.test.ts tests/friendly-ui.test.tsx tests/productsAdmin.test.ts`.

## 20. Customer activity and what each customer buys

Customer analytics live on the Customers page and the customer's own page,
**never on Home** (the owner's rule).

**Customers → Activity** (beside *Who owes*) sorts every customer by how they buy
(`src/main/services/customerActivity.ts`, over `customer:activity-list`). Each is
judged against their own rhythm, where a visit is a day with a sale:

| Status | Rule |
|---|---|
| New | under 3 visits, the first within 30 days |
| Gone quiet | no visit for max(14, 1.5 × usual gap) days; 30 without a usual gap |
| Lost | no visit for max(90, 4 × usual gap) days; 90 without |
| Slowing | still visiting, but the last 30 days' spend is under half the 30 before |
| Active / Never bought | the rest |

The usual gap needs 3 visits. Spend is net of customer returns (dated the day of
the return) and leaves voided sales out. It opens on *Gone quiet*, biggest
lifetime spenders first.

**A customer → What they buy** (`customer:product-insights`, period 30 / 90 days,
1 year or all) shows each product in its own units ("2 CRATE + 4 UNIT"), spend
against the period before, products the customer **stopped buying** (bought on
3+ days, none for max(21, 2 × usual gap) days before their own last visit), and
spend by month.

The intelligence *customer winback* item uses the same `classifyActivity()`, and
the Home brief (`getIntelligenceBrief`) leaves `CUSTOMER` items out; they stay in
the full Intelligence screen.

Verify with `npx vitest --run tests/customerActivity.test.ts tests/customer-insights-ui.test.tsx tests/intelligence.test.ts`.

## 21. Money owed to us — who to chase, reminders, promises

Credit limits, due dates, debt statuses, follow-ups and payment promises came with
migration 0040 (`debtCollection.ts`, the customer's **Collection** tab). This adds
the daily routine on top. The plan, with what is still open, is
`docs/plan-debt-collection.md`.

**Customers → To chase** (`DebtChaseView.tsx`, a view beside *Who
owes* and *Activity*) lists everyone who owes, one row per customer
(`listDebtChaseList`, IPC `debt-collection:chase-list`). Filters: *To chase today*
(default), *All overdue*, *Promised to pay*, *Everyone who owes*. Each row:
**Remind**, **Log a call**, **Take payment**; the row opens the customer's
Collection tab. *Who owes* shows one line above its list when anyone needs
chasing (*"3 customers to chase today · GHS … · 1 promise due today"*). Nothing
goes on Home (§20).

Why a customer is on today's list (`chaseReason`, in this order): a promise due
today; their **latest** follow-up's next date has come; or they're overdue with
nothing pending. Contacting them today, or an open promise / next follow-up in the
future, moves them to *Waiting*. Not overdue and nothing due → *Not due yet*.

**Promises settle themselves** (`src/main/services/debtPromises.ts`):

- A payment (`recordCustomerPayment`, same transaction) marks an OPEN promise
  **KEPT** once payments since it was made reach the promised amount, or the
  customer owes nothing. A part payment leaves it open. Audited
  `PAYMENT_PROMISE_KEPT`.
- An OPEN promise past its date is **BROKEN** at boot and whenever the chase list
  loads (`expireBrokenPromises`, SYSTEM worker, audited `PAYMENT_PROMISE_BROKEN`).
- Either way, a sale left PROMISED goes back to CURRENT (so it shows overdue)
  unless another open promise still covers it.

**Reminders** (`DebtReminderDialog.tsx`). Counter sends nothing itself: no gateway,
no cost, no customer numbers to a third party. Remind shows the message, then
opens WhatsApp (`https://wa.me/233…?text=`) or the SMS app (`sms:+233…?body=`)
for the worker to press send. Main builds both links from the customer's stored
number. On the shop PC main opens it (`debt-collection:reminder-send`, only when
there is no LAN request session — the same rule as the download page); on a LAN
phone the dialog shows real links the phone's browser follows. Either way it
records a follow-up (`WHATSAPP`/`SMS`, `REMINDER_SENT`, the message as the note,
next follow-up in 3 days). The message asks to pay by the open promise's date,
otherwise in 3 days.

The wording is the shop's: Settings → Shop → **Payments → Reminder message**
(OWNER/FOUNDER, `device_config.debt_reminder_template`, audited
`DEBT_REMINDER_TEMPLATE_CHANGED`), filling `{name} {shop} {owed} {overdue} {date}`.
It says GHS, not the cedi sign, which would push an SMS into a shorter encoding.

**Sync.** Follow-ups and promises flow up to the central store like sales
(migration 0060, §10, since v0.4.16), including the rows written before it. A
promise's later KEPT / BROKEN / CANCELLED replaces its OPEN centrally, since
`ingest` upserts by row id. HQ reads them through the views
`customer_debt_followups_central` and `customer_payment_promises_central`
(`supabase/migrations/20261216000000_debt_collection_central.sql`, deployed).

The credit limit at the till is still a hard refusal (deliberately).

Verify with `npx vitest --run tests/debtPromises.test.ts tests/debt-collection-ui.test.tsx tests/debtCollection.test.ts tests/customerCredit.test.ts tests/syncPush.test.ts tests/debt-collection-sync-migration.test.ts`.

## 22. Reports and Settings layout

**Reports** has five tabs, each answering one question (`ReportsScreen.tsx`):
Overview (Summary · Charts), Sales (Sales · Customers · Prices), Stock, Profit
(By product · Whole shop) and Money (Summary, §17, with *Record money* under it ·
Money in and out · What it's worth · Bills owed · Owner took out · Taxes · Risks).
Whole shop and Money are owner-only, except Taxes. All reports share one date range
(`useReportRange` in `DateRangePicker.tsx`). The old *Legacy position* and *Legacy
cashflow* tabs are gone; their IPC channels remain.

**Settings** has six tabs with a page switch under each (`SettingsScreen.tsx`):
Shop (Shop type · Payments · Shifts · Look & printers), Workers, Products (Products · Bulk
prices), Suppliers (Suppliers · Supplier payments · Reorder), To review (Breakage ·
Reprints · Exceptions · Audit log) and This computer (Backups · Import / Export ·
Sync · Phone access · About). Reports' supplier-payment and reorder links open
their page directly.

**Overview → Charts** (`GraphsTab.tsx`, parts in `components/chartParts.tsx`) is
grouped into Sales, Stock, Money and Staff. Sales compares with the same number of
days before (dashed line, "9% up"), and has a busy-hours grid. Clicking a day or a
product opens Recent sales filtered to it; a customer opens What they buy; a stock
bar opens its history. Figures are net of returns and count a crate as its pieces.
Tax shows only in the VAT build. Money out counts supplier payments (by the date
paid), expenses, drawings and tax paid; only tax is left off the by-day chart.
Verify with
`npx vitest --run tests/reportsGraphs.test.ts tests/charts-ui.test.tsx`.

## 23. Shifts that close by themselves

Settings → Shop → **Shifts** (OWNER/FOUNDER, off by default, audited
`SHIFT_SETTINGS_CHANGED`; `src/main/services/autoCloseShifts.ts`). On, the main
process checks at start-up and every five minutes. It closes a shift once the first
closing time after it opened has passed **and** its worker has done nothing audited
for 30 minutes. A shift with a void waiting for approval is left for the next check.
The app must be running; a PC switched off closes it at the next start.

**The cash is never assumed right.** Nobody counted, so the shift is marked
`closed_uncounted` (migration 0061). Its counted figure is only a copy of the
expected one (the table's CHECK wants a number); no `cash_counts` row is made up.
Such shifts are left out of the cash-difference reports, show as *Cash not counted*
in the daily summary, and go on the owner's **Staff actions** list with the cash the
drawer should hold. The worker is told at Open shift. If they had already typed a
count, that count is used and the shift closes as normal. Any query over
`cash_variance_pesewas` must exclude `closed_uncounted = 1`.

A till left on another screen goes to Open shift within a minute; its cart is kept.
The usual shift-close backups run. With no shift open, a waiting update can install
(§16).

Verify with `npx vitest --run tests/auto-close-shifts.test.ts tests/print-and-shift-settings-ui.test.tsx`.

## 24. Moving money: till, safe, bank, MoMo

`src/main/services/moneyMoves.ts`, migration 0062. A move is never income or a
cost; only a charge is (bank fees). It needs the shop's books started (§18).

**The cashier's drawer stays right.** A move out of a till with an open shift
names that shift (`account_transfers.from_shift_id`, `to_shift_id` for cash coming
in), and the drawer stops expecting the cash at once. Every place that works out
drawer cash adds `cashMovedNet()` (`drawerCash.ts`): shift close, Money out,
"Cash in tills", the position report. Add it to any new one. The limit is what the
drawer should hold; for other places, the account's balance. A past-dated move
from before the shift opened leaves the drawer alone.

**So do an owner's payments** (`src/main/services/tillCash.ts`, table
`till_cash_entries`). Cash paid from a till to a supplier, for a cost, bill or
equipment, and a loan, sale of equipment or the owner's own money put into it,
is tied to the shift open on that till and counted in `cashMovedNet()`. It
refuses more than the drawer should hold. A payment dated before the shift
opened, or from a till with no open shift, leaves drawers alone. Any new way to
pay from an account must call `recordTillCash` in its own transaction. Cash to a
supplier asks *Where did the cash come from?*; before the books start that lists
the open shifts, and an owner's cost means the one open shift (refused when
several are open). The cashier sees these in Money out, without names. The table
isn't synced: the payments themselves are.

**On the way to the bank.** Cash going to a bank is `ON_THE_WAY` until someone
confirms it, and sits in its own account (`financial_accounts.in_transit`), so it
stays in the shop's total. Then, once only:

- **It reached the bank** (`DEPOSITED`), with the slip number. Less than was sent
  needs an owner and a note; the rest is a loss (`CASH_OVER_SHORT`).
- **It came back** (`RETURNED`), to the safe, or for an owner to the open till.

An owner can tick *It is already in the bank* to skip this. The on-the-way account
is never counted, renamed or paid from.

| Who | May |
|---|---|
| Supervisor (PIN) | Move cash from an open till to the safe or a bank; confirm a deposit another person approved. Both go on the owner's **Staff actions**. |
| Owner, founder (PIN) | Everything, including charges, past dates and their own deposits |

Supervisors never see balances on these screens.

**Where:** Money out → Drawings & cash → *Cash moved out* asks where it is going
and who is taking it; before the books start it is still a plain cash drop.
Reports → Money → *Move money* is the owner's form. *Money on the way to the bank*
shows on both, and Home lists deposits to confirm for supervisors and owners.

Verify with `npx vitest --run tests/moneyMoves.test.ts tests/tillCash.test.ts tests/money-moves-ui.test.tsx tests/cashDrops.test.ts tests/ownerManagementPack.test.ts`.
