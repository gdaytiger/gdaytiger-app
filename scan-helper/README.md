# Scan helper

Lets the **Scan** button on the TigerOS Invoices page drive the café scanner (Canon G6065).

TigerOS lives in the cloud and can't reach the printer, so this small Node program runs on a
machine on the café network. It long-polls the Apps Script web app; when you tap Scan it scans
the glass over eSCL (AirScan — no Canon software needed) and uploads the file, which then goes
through the normal Invoice Inbox pipeline (Claude read → email gday@ → Drive → log).

## Setup (Mac)

1. Apps Script editor → run `createScanHelperSecret()` → copy the `SCAN_HELPER_SECRET=…` line from the log.
2. `cp .env.example .env` and fill in `WEBAPP_URL` (Deploy → Manage deployments → Active web app URL) and the secret.
3. `npm install`
4. Check it can see the printer: `npm run find`
5. Test a scan (put something on the glass): `npm run test-scan` → opens nothing, writes `test-scan.pdf`
6. Install so it runs at login: `./install-mac.sh`

Logs: `tail -f ~/Library/Logs/gdaytiger-scan-helper.log`  ·  Remove: `./install-mac.sh --remove`

The Mac must be on and awake. If it's not, TigerOS shows "Scanner offline".

## Moving to a Raspberry Pi / café server later

Node 18+, then: copy this folder (with `.env`), `npm install`, and install
`gdaytiger-scan-helper.service` (instructions inside the file). Then run
`./install-mac.sh --remove` on the Mac. Nothing in TigerOS or Apps Script changes.

## Notes

- Listens 5am–9pm Melbourne by default (`ACTIVE_FROM` / `ACTIVE_TO`) to keep Apps Script quiet overnight.
- If discovery ever fails (e.g. a network that blocks mDNS), set `PRINTER_URL` from `npm run find`
  output, or give the printer a fixed IP in the router.
- The helper's secret only works for scanning — it can't add products or read invoices.
