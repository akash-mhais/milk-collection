# Milk Collection

A milk collection register for small dairies and collection centres. It runs in the browser, works offline, and installs to a phone's home screen.

- Home dashboard: today's collection, 7-day chart and farmers who have not yet poured
- Daily milk entry by farmer code, with rate filled in from a cow/buffalo rate chart
- Farmer passbook with running balance
- Bills for 10-day, 15-day or monthly cycles: milk amount minus advances, deductions and payments
- WhatsApp slips, bills and statements
- Fat × SNF rate chart filled from a base rate, with any single rate editable
- Rate table by fat, per-litre bonus, feed and product sales deducted from bills
- Shift report, payment register, UPI payment link, SMS or WhatsApp slips
- Expenses, milk sales and a profit report, with CSV export
- English, Hindi, Marathi and Gujarati; light and dark themes

## Run it locally

No build step. Serve the folder with any static file server:

```
python -m http.server 8090
```

Then open http://localhost:8090.

## Put it online

Upload the whole folder, unchanged, to any static host that serves over HTTPS (Netlify, Cloudflare Pages, GitHub Pages, Firebase Hosting). HTTPS is required for offline use and "Add to Home screen".

The live copy at https://akash-mhais.github.io/milk-collection/ is served from the `gh-pages` branch: push every change to both `main` and `gh-pages`.

After changing any file, bump `CACHE` in `sw.js` (for example `milk-collection-v9`) so installed phones pick up the new version.

## Where the data lives

All data is stored in the browser on the device that entered it (`localStorage`). Unless cloud sync is set up (below), there is no account, server or sync.

- **Backup:** More > Backup > Download backup saves a JSON file. Restore it on any device from the same screen.
- **Safety copy:** once a day the app keeps a copy of the data as it was before the first change of that day, and falls back to it if the main copy cannot be read.
- Clearing the browser's site data, or uninstalling the browser, erases everything. Keep backups.

## Cloud sync (optional)

With sync on, every phone signed in to the same account shares one register. Each phone keeps a full copy and works offline; changes upload when internet is back. Sync uses a free Firebase project that you own.

1. Go to https://console.firebase.google.com and create a project (Analytics is not needed).
2. **Build > Authentication > Get started**, then enable the **Email/Password** provider.
3. **Build > Realtime Database > Create database**. Pick the nearest location and start in locked mode.
4. Open the database's **Rules** tab, replace everything with the rules below, and publish:

   ```json
   {
     "rules": {
       "dairies": {
         "$uid": {
           ".read": "auth != null && auth.uid === $uid",
           ".write": "auth != null && auth.uid === $uid"
         }
       }
     }
   }
   ```

5. **Project settings > General > Your apps**, add a Web app, and copy `apiKey` and `databaseURL` into `sync-config.js`.
6. In **Authentication > Settings > Authorized domains**, add the domain the site is served from (for example `akash-mhais.github.io`).
7. Bump `CACHE` in `sw.js`, publish, then open More > Cloud sync and create an account.

How it behaves:

- Each account sees only its own data. Share one account's email and password among the phones of one dairy.
- If two phones change the same record before syncing, the change that syncs last is kept.
- Signing out, or "Delete all data", affects only that phone. The cloud copy stays.
- Restoring a backup while signed in merges it with the cloud copy rather than replacing it.
- Milk entries are stored by month; a routine sync checks this month and last month, and "Sync now" checks everything.

`tools/mock_server.py` is a test server that imitates Firebase locally: `python tools/mock_server.py . 8093`.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page shell and security policy |
| `styles.css` | Design tokens and components |
| `app.js` | All app logic |
| `i18n.js` | Translations |
| `sync.js`, `sync-config.js` | Cloud sync engine and its settings |
| `icons.js` | Icon set (generated from Lucide) |
| `sw.js`, `manifest.json` | Offline support and install metadata |

## Credits

- Icons: [Lucide](https://lucide.dev), ISC License (`licenses/LUCIDE-LICENSE.txt`)
- Typeface: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1 (`licenses/INTER-LICENSE.txt`)
