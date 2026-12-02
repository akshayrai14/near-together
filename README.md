# Near Together

**A whole city. Just the two of you.**

**[Open the app](https://near-together.vercel.app)**

A private, mobile-friendly location-sharing map for two browsers. One red heart, one yellow heart, and a little more closeness. Built with vanilla JavaScript, Leaflet, and OpenStreetMap, with a database-free Vercel backend powered by **private Vercel Blob storage**.

![Desktop view of Near Together with two demo hearts and illustrated city landmarks](docs/images/desktop-map.png)

## Made for your small world

- **Two seats, one private invite.** The creator gets red; one invited browser gets yellow. Concurrent claims cannot admit a third browser.
- **Invite someone new.** Person one can clear the yellow seat, remove its saved location, revoke the old browser's access, and create a fresh invite. The red seat stays unchanged. Old invite links stop working.
- **Hearts on the map.** Recent shared positions pulse gently; stale or paused positions stay visible without pulsing. Accuracy circles show GPS uncertainty. Reduced-motion preferences are respected.
- **Three familiar cities.** Jump to Delhi / Noida, Bengaluru, or Varanasi, with twelve original illustrated landmark pins: Kashi Vishwanath, Akshardham, CHRIST Central Campus, railway stations, gardens, and more.
- **Honest timestamps.** See when each location was measured, when permission was last observed being granted, and when access was confirmed.
- **Battery-conscious by default.** One low-power GPS check every two minutes while visible. Manual refresh requests a precise fix. No continuous GPS watch, background polling, or tracking after closing.
- **Comfortable on mobile.** A map-first layout, large touch controls, and a reachable Share / Refresh / Pause bar. Clean monochrome surfaces keep the two heart colors distinct.
- **No database server.** Vercel stores one small private JSON blob per map, with consistent reads and ETag-conditional writes to preserve simultaneous updates.

<p align="center">
  <img src="docs/images/mobile-map.png" alt="Near Together on a phone, showing the map, both people, and the bottom location controls" width="310">
  &nbsp;&nbsp;
  <img src="docs/images/mobile-welcome.png" alt="Mobile welcome screen with the Create our map button" width="310">
</p>

*Screenshots use simulated demo locations, not anyone's actual location. Map data &copy; [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).*

### Reuse your map

From person one's browser, choose **Invite someone new**, confirm **Remove person two**, then **Copy invite link** and send the new link privately. The previous yellow browser loses access, its saved location is cleared, and the next person gets the yellow heart.

<img src="docs/images/replace-person.png" alt="Confirmation before removing person two and creating a fresh invite" width="310">

## Run locally

Requires **Node.js 22 or later**.

```bash
npm ci
npm start
```

Open **http://localhost:3000**, create a map, allow location, and copy the invite to another browser profile or private window. Two normal tabs in the same profile share the same seat. To test two phones, use the deployed HTTPS address: `localhost` only refers to the current device, and plain HTTP LAN addresses cannot request browser geolocation.

Local development needs no cloud credentials: it uses `data/rooms.json` and server-sent events. Keep that folder private. Its maps are **not uploaded or migrated** when you deploy to Vercel.

## Deploy to Vercel

1. Import **[akshayrai14/near-together](https://github.com/akshayrai14/near-together)** as a new Vercel project. Keep the **Root Directory** at the repository root and the framework preset at **Other**. The checked-in configuration sets `npm run build`, the `dist` output folder, and the Mumbai function region.
2. In the project's **Storage** tab, create a **Blob** store with **Private** access in **Mumbai (`bom1`)**. Do **not** use public storage for location data. Connect it to the project's Production environment; use a separate private store for Preview if you want isolated preview data.
3. Use the connected store's default **OIDC** access. Vercel supplies `BLOB_STORE_ID` and its rotating `VERCEL_OIDC_TOKEN` to the server. Alternatively, select **Add a read-write token env var to this connection** to supply `BLOB_READ_WRITE_TOKEN`. Never put these credentials in frontend code or GitHub.
4. Deploy or redeploy after connecting storage. Open the production HTTPS URL and create a fresh map there. Send its invite privately to the second device.

No database, always-on server, or external realtime service is required. The serverless entry point is `api/index.js`; explicit rewrites send every nested `/api/` URL to this function. Static assets and local Leaflet files are prepared by `scripts/build.js`. `GET /api/health` reports the selected storage and sync mode. A successful health response alone does not verify storage credentials; creating a map does.

**Storage setup is required, not optional.** Without a connected private store, the page can load but room creation and updates fail visibly. Vercel deployments never fall back to a temporary local database.

### Sync and usage

On Vercel, each visible, online browser fetches the latest map every **30 seconds**. Your own successful updates appear immediately; partner updates appear on the next poll. Polling retries with backoff after an error and stops entirely while hidden or offline. Recent positions can remain recent for up to three minutes after a browser closes; this is last-measurement freshness, **not proof that the other person is online**.

There are no presence-heartbeat writes, location history, or uploads for unchanged automatic coordinates and accuracy. Manual refresh can publish a fresh measurement at the same place. Permission confirmation is sent once per sharing session. Reads bypass Blob's cache so joins, pauses, and updates are not delayed by stale storage content; competing writes retry against the latest ETag.

**Database-free does not mean unlimited free storage operations.** Vercel currently includes 10,000 simple Blob operations and 2,000 advanced operations on Hobby; reads, writes, function requests, and transfer still count. Two visible browsers polling every 30 seconds make roughly 240 map reads per hour, before reads needed for writes. Two moving devices can produce roughly 60 position writes per hour, plus setup and permission writes. Keep the app closed when not needed and monitor the project's [Blob usage](https://vercel.com/docs/vercel-blob/usage-and-pricing).

## Permissions and privacy

- The app requests a browser cookie lifetime of 400 days, but browsers can shorten it or clear storage. Seats identify browser profiles, not verified people. Clearing cookies loses the seat; a filled yellow seat can be cleared by person one using **Invite someone new**, followed by **Remove person two** and a fresh invite. Losing the red seat requires creating a new map.
- Sharing resumes on reopening unless paused. If permission has expired back to **Ask**, the app requests it again; tap **Share my location** if the browser blocks automatic prompts. A **Blocked** permission must be changed in browser site settings. Websites cannot extend permission expiry.
- **Permission last given** only records grant transitions this app observes. If permission was already granted, its original date is unavailable and shows **Not recorded**. **Access confirmed** is separate from permission-grant time. **Location updated** uses the position's measurement timestamp, not page-open time.
- Automatic positioning allows two-minute cached fixes, uses low accuracy, and times out after ten seconds. Manual refresh requests high accuracy, no cached position, and a fifteen-second timeout. Browsers ultimately control positioning hardware. An in-progress one-shot request cannot be canceled, but results arriving after suspension are ignored.
- Last-known positions remain saved until replaced or the yellow seat is cleared; pausing does not erase them. Only the latest position is retained. Clearing person two removes their saved position and permission records from the current map. An open removed browser clears its map on its next sync; API access is revoked immediately. This cannot erase information someone already saw or saved. The app cannot collect locations with the browser closed. Operators can delete a map's private blob to remove it; local operators can remove maps from the file store while the server is stopped.
- Private invites use URL fragments, and API access requires the assigned HttpOnly cookie. Keep invites private: whoever claims an unused invite first receives the yellow seat. The server operator can access stored locations; this is not end-to-end encryption.
- OpenStreetMap receives tile requests for the geographic areas you view. No analytics, external fonts, or reverse-geocoding service are included. Keep the visible attribution and follow the [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/); use a suitable tile provider before high-volume deployment.
- Pair-creation rate limits are best-effort per function instance, not a distributed anti-abuse service. For a widely shared public deployment, configure Vercel Firewall rate limits for the room-creation and join endpoints.

## Project layout

```text
api/                 Vercel serverless entry point
public/              Responsive interface, map, hearts, and landmark artwork
scripts/build.js     Static asset build, including local Leaflet assets
server.js            Shared authenticated API and local HTTP server
storage.js           Local file store and conditional private Blob store
test/                API, storage-concurrency, and browser checks
docs/images/         Demo screenshots shown in this README
vercel.json          Deployment routing, security headers, and function settings
```

For standalone Node hosting, use one process, HTTPS, a persistent `DATA_DIR`, and `SECURE_COOKIES=1` behind your HTTPS proxy. Allow unbuffered `/api/rooms/*/events` connections. The local file store is not designed for multiple processes or replicas. To explicitly use Blob with a standalone server, set `STORAGE_MODE=blob` and provide server-side Blob credentials.

## Checks

```bash
npm test
npx playwright install chromium
npm run test:browser
npm run build
```

Browser checks use isolated local stores, mock community map tiles, and exercise both local events and serverless polling. They do not read production locations or consume real Blob operations. Generated output, credentials, local room data, and browser profiles are excluded from Git.

## Built with

[Leaflet](https://leafletjs.com/) (BSD-2-Clause), [OpenStreetMap](https://www.openstreetmap.org/copyright), [Vercel Blob](https://vercel.com/docs/vercel-blob), and [Playwright](https://playwright.dev/) for browser checks. Landmark illustrations and heart artwork are part of this project. Landmark information sources are linked in the map's popups.
