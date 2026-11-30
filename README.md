# Milk Collection

A milk collection register for small dairies and collection centres. It runs in the browser, works offline, and installs to a phone's home screen.

- Home dashboard: today's collection, 7-day chart and farmers who have not yet poured
- Daily milk entry by farmer code, with rate filled in from a cow/buffalo rate chart
- Farmer passbook with running balance
- Bills for 10-day, 15-day or monthly cycles: milk amount minus advances, deductions and payments
- WhatsApp slips, bills and statements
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

After changing any file, bump `CACHE` in `sw.js` (for example `milk-collection-v7`) so installed phones pick up the new version.

## Where the data lives

All data is stored in the browser on the device that entered it (`localStorage`). There is no account, server or sync.

- **Backup:** More > Backup > Download backup saves a JSON file. Restore it on any device from the same screen.
- **Safety copy:** once a day the app keeps a copy of the data as it was before the first change of that day, and falls back to it if the main copy cannot be read.
- Clearing the browser's site data, or uninstalling the browser, erases everything. Keep backups.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page shell and security policy |
| `styles.css` | Design tokens and components |
| `app.js` | All app logic |
| `i18n.js` | Translations |
| `icons.js` | Icon set (generated from Lucide) |
| `sw.js`, `manifest.json` | Offline support and install metadata |

## Credits

- Icons: [Lucide](https://lucide.dev), ISC License (`licenses/LUCIDE-LICENSE.txt`)
- Typeface: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1 (`licenses/INTER-LICENSE.txt`)
