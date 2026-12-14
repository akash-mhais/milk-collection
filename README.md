# Milk Collection

A milk collection register for small dairies and collection centres. It runs in the browser, works offline, and installs to a phone's home screen.

- Home dashboard: today's collection, 7-day chart and farmers who have not yet poured
- Daily milk entry by farmer code, with rate filled in from a cow/buffalo rate chart
- App lock PIN with a limited staff PIN, and an edit history of corrections and deletions
- CLR to SNF, rate charts scheduled from a date, rate chart paste from Excel, Bluetooth slip printing (experimental)
- Farmer advances recovered by a manual cut on each bill, feed as its own entry, and a plant account (milk sent, quality, advances taken, payments received)
- Pay all, bank payment file, send all bills on WhatsApp, loans with instalments, feed stock, dispatch shortage, yearly statement
- Android app (Trusted Web Activity) with a first screen to choose Dairy or Farmer; dairy and farmers sign in with Google
- Farmer Google login: the dairy adds the farmer's Gmail, and the farmer sees only their own records
- Farmer photo, and a separate farmer page where each farmer logs in to see only their own records
- Farmer profile: search by name, ID or mobile; milk entries, quality averages, account, past bills and bank details
- Bills for 10-day, 15-day or monthly cycles: milk amount minus advances, deductions and payments
- Slips and bills shared on WhatsApp as receipt pictures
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

After changing any file, bump `CACHE` in `sw.js` (for example `milk-collection-v24`) so installed phones pick up the new version.

## Where the data lives

All data is stored in the browser on the device that entered it (IndexedDB, through `store.js`; data saved by older versions in `localStorage` is moved across automatically). Until someone signs in (below), nothing leaves the phone.

- **Backup:** More > Backup > Download backup saves a JSON file. Restore it on any device from the same screen.
- **Safety copy:** once a day the app keeps a copy of the data as it was before the first change of that day, and falls back to it if the main copy cannot be read.
- Clearing the browser's site data, or uninstalling the browser, erases everything. Keep backups.

## Accounts and cloud sync

The app is connected to the Firebase project `milk-register-54b35d` (settings in `sync-config.js`). Signing in is optional: without it the app stays offline-only on one phone.

- **Sign-in methods:** Google, email and password, and mobile number with OTP. Google, mobile and email each open a separate account, so a dairy must use the same method on every phone.
- **Mobile number sign-in is switched off** (`phone: false`). To turn it on: put the Firebase project on the Blaze plan, enable the Phone provider under Authentication > Sign-in method, set `phone: true`, and publish.
- **Where data is stored:** Firebase Realtime Database (Singapore), under `dairies/<account id>`. The rules in `database.rules.json` let an account read and write only its own data.
- **How sync behaves:** each phone keeps a full copy and works offline. If two phones change the same record before syncing, the change that syncs last is kept. Signing out or "Delete all data" affects only that phone. Restoring a backup merges with the cloud copy.

Farmer logins:

- In a farmer's profile, Details & login > Create farmer login makes a private link and a 4-digit PIN. The farmer opens `farmer.html` through that link and sees only their own last three months: milk entries, payments, bills and balance, read-only.
- The owner's phone publishes a copy of that farmer's data to `portal/<link id>/<hash of link id and PIN>` on each sync. Reading it needs both the link and the PIN; nothing under `portal` can be listed.
- New PIN or Turn off removes the old copy, so the old link and PIN stop working.

Publishing:

```
firebase deploy --only hosting      # https://milk-register-54b35d.web.app
firebase deploy --only database     # security rules (after any change to database.rules.json)
git push origin main main:gh-pages  # https://akash-mhais.github.io/milk-collection/
```

Testing sign-in and sync without touching real accounts: run `firebase emulators:start --only auth,database`, then `python tools/mock_server.py . 8093` and open http://localhost:8093. That server points the app at the emulators.

## Android app

The APK wraps the live site in a Trusted Web Activity (Chrome runs it full screen). The Android project lives outside this repository at `C:\Users\sanji\dev\milk-app-android`, with its signing key in `keystore/` there. `.well-known/assetlinks.json` here must list that key's SHA-256 fingerprint, or the app shows a browser address bar. Build with `gradlew.bat assembleRelease` in that folder.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page shell and security policy |
| `styles.css` | Design tokens and components |
| `app.js` | All app logic |
| `store.js` | On-device storage (IndexedDB with a localStorage fallback) |
| `i18n.js` | Translations |
| `sync.js`, `sync-config.js` | Sign-in, cloud sync and the Firebase project settings |
| `vendor/` | Firebase sign-in library |
| `firebase.json`, `database.rules.json` | Firebase hosting, sign-in providers and database rules |
| `icons.js` | Icon set (generated from Phosphor Icons) |
| `farmer.html`, `farmer.js`, `farmer.webmanifest` | The farmer's own read-only page |
| `sw.js`, `manifest.json` | Offline support and install metadata |

## Credits

- Design: "Mint Glass" — soft mint background, white rounded cards, lemon-yellow main card, black pill buttons, round floating tab buttons; Poppins + Hind fonts (Latin, Devanagari, Gujarati; OFL, self-hosted)
- Icons: [Phosphor Icons](https://phosphoricons.com), MIT License (`licenses/PHOSPHOR-LICENSE.txt`)
- Sign-in: [Firebase JavaScript SDK](https://firebase.google.com), Apache License 2.0 (`licenses/FIREBASE-LICENSE.txt`)
- Typeface: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1 (`licenses/INTER-LICENSE.txt`)
