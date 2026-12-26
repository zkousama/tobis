<p align="center">
  <img src="public/icons/icon-512.png" width="96" height="96" alt="Tobis icon: a bus on the Agadir coast road under the sun">
</p>

<h1 align="center">Tobis</h1>

<p align="center">
  Bus and Trambus trip planner for Greater Agadir. Works offline. French, Darija and English.<br>
  <a href="https://tobis.pages.dev"><b>tobis.pages.dev</b></a>
</p>

<p align="center">
  <a href="https://github.com/zkousama/tobis/actions/workflows/deploy.yml"><img src="https://github.com/zkousama/tobis/actions/workflows/deploy.yml/badge.svg" alt="deploy"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
</p>

<table align="center">
  <tr>
    <td align="center"><img src="docs/screenshots/home.png" width="220" alt="Home: the map around you, the stops nearby with lines 3 and 5, and 'Où allez-vous ?'"><br><sub>Stops near you</sub></td>
    <td align="center"><img src="docs/screenshots/results.png" width="220" alt="Trip options from Talborjt to Dcheira: the Trambus in 38 min, line 5 in 52 min"><br><sub>Every way there, compared</sub></td>
    <td align="center"><img src="docs/screenshots/trip.png" width="220" alt="Trip steps: walk 5 min to Rue de la Foire, take the Trambus towards El Hajeb"><br><sub>Where to get on and off</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/closeup.png" width="220" alt="Street drawing of a stop: cross the road, then wait for line 3 towards Vallée des Oiseaux"><br><sub>Which side of the road</sub></td>
    <td align="center"><img src="docs/screenshots/ride.png" width="220" alt="Ride mode on the Trambus: 15 stops before getting off at Ahl Souss"><br><sub>Counts the stops as you ride</sub></td>
    <td align="center"><img src="docs/screenshots/darija-dark.png" width="220" alt="Trip options in Darija, right to left, dark theme"><br><sub>Darija, dark mode</sub></td>
  </tr>
</table>

In 2026 Google Maps stopped showing Agadir's buses: ask for a route and you get driving or walking. I take these buses, so I built a planner for them. Tobis is Darija for bus.

It's a web app. Add it to your home screen and once it has loaded it works with no signal.

## Put it on your phone

Open [tobis.pages.dev](https://tobis.pages.dev), then:

- **iPhone (Safari):** Share, then *Add to Home Screen*. Open it once with signal so it saves the lines and the map.
- **Android (Chrome):** tap *Installer l'appli* when it offers, or find it in *Menu*.

It updates itself the next time it opens with signal.

## What it does

- Which bus or Trambus to take, where to wait, how many stops to ride, where to get off and how far you'll walk.
- Every way there side by side (bus combinations, the Trambus, walking, the airport taxi) on time, price and walking. In Options you can avoid lines, turn buses or the Trambus off, or prefer fewer changes or less walking.
- Leave now, leave at a time or arrive by one, any day. The airport bus follows ALSA's timetable. The other lines have none published, so their times are estimates.
- A drawing of the street at the stop: which side to wait on, where to cross, and the stop for the other direction.
- Ride mode follows you by GPS, counts the stops and buzzes before yours. It can also say each step out loud, in French, Darija or English, including how far the stop is and which way as you walk to it.
- Each stop lists its lines. Each line shows its stops, and the airport bus its departures by day.
- Search finds neighbourhoods, streets, stops, pharmacies and shops offline, misspellings included. For somewhere else, paste a Google Maps link or a plus code.
- Sends a trip on WhatsApp as a link that opens the same trip.
- Remembers the trips you make often.
- Works with no signal. The lines, search and walks are saved on the first visit, and the detailed map on Wi-Fi or when you tap *Télécharger* (13 MB), so it doesn't eat your mobile data.
- Light and dark themes, large text, Darija right to left, and labels for screen readers.

## How it works

- **Routes:** a round-based search (like RAPTOR) over every line and direction, with up to 2 changes. Waits come from each line's frequency (the Trambus comes every 8 minutes) and ride times from the distance between stops.
- **Walking:** street distances and paths from a small street graph shipped with the app (`public/data/agadir-walk.bin`).
- **Map:** vector tiles of Greater Agadir cut from the Protomaps world build (`public/basemap/agadir.pmtiles`). The build cuts the file into 128 KB pieces, and the phone only fetches the ones it shows. Every phone keeps the whole city down to its main streets, which stand in for the detail when there's no signal.
- **Ride mode:** GPS and the phone's compass, so it works offline too. It keeps the screen on while you ride.
- **Search:** a prefix and typo-tolerant index built on the phone. Short `maps.app.goo.gl` links need a connection: a Cloudflare Pages Function opens them (`functions/api/expand.js`).

## Data

| What | Source | Licence |
|---|---|---|
| Lines, stop order, fares | ALSA Agadir, the public data behind alsa.ma/fr/agadir (`scripts/fetch-alsa.mjs`) | © ALSA, used as published |
| Airport bus timetable | ALSA's airport shuttle page | © ALSA, used as published |
| Trambus stations, frequency, fare | beta.amalway.ma, stations as mapped in OpenStreetMap | © Amalway / ODbL |
| Streets, stops, places | OpenStreetMap | ODbL 1.0 |
| More places (shops, clinics, offices) | Overture Maps, places theme | CDLA-Permissive-2.0 |
| Base map | Protomaps daily build, from OpenStreetMap | ODbL 1.0 |
| Icons | Tabler Icons | MIT |

The sources disagree. ALSA's site kept listing line 22 for months after the Trambus replaced it, and riders know about a new terminus before any feed shows it. So each fact (a line runs, its fare, how often it comes, where it ends) is a claim with a source, a date and a link, and `scripts/council.mjs` settles them:

- An operator announcement outranks the operator's site, which outranks OpenStreetMap and the press, which outrank a rider.
- A site that hasn't changed since an announcement doesn't overrule it.
- A rider's report shows in the app as unconfirmed until a credible source agrees.

Every build writes its verdicts and reasons to [`data/reports/council.md`](data/reports/council.md), and each line in the app says what its data rests on. How claims are added, and how riders' ride times and reports come in: [docs/data.md](docs/data.md).

The built data in `public/data/` is a derived database of OpenStreetMap and is available under the ODbL.

## Build

```sh
bun install
node scripts/fetch-osm.mjs agadir          # OpenStreetMap snapshot into data/raw/agadir/
node scripts/fetch-alsa.mjs                 # ALSA lines and fares
overturemaps download --bbox=-9.95,29.92,-9.08,30.78 --type=place -f geojsonseq -o data/raw/agadir/overture/places.geojsonseq
node scripts/extract-basemap.mjs agadir 15  # offline map
node scripts/build-data.mjs agadir          # network, places, quality report
node scripts/build-walk.mjs agadir          # walking graph
bun run check:walks                         # 400 walks across the city, checked
bun run check                               # types, lint, tests
bun run build
```

`overturemaps` is the Overture Maps Python CLI (`pip install overturemaps`).

The screenshots come from the built app in a real Chrome: with a local server and Chrome's debugging port open, `bun run screenshots` retakes them into `docs/screenshots/`.

Other cities: add a `cities/<id>.json` with its bounding box and networks, and run the same scripts with that id.

## Deploy

GitHub Actions deploys it (`.github/workflows/deploy.yml`). Each push and pull request runs the checks, builds, and drives a headless Chrome through every scenario as a phone and as a desktop (`scripts/smoke.mjs`: search, trips, options, ride mode with a simulated GPS, reports, settings, Darija, 200 % text, no signal), with an axe accessibility check (WCAG 2.2 AA) on each screen. A push to `master` deploys tobis.pages.dev, and *Run workflow* deploys preview.tobis.pages.dev.

The built data and map aren't in git. They ship as a GitHub release, and `data.lock.json` pins the one a deploy uses. After rebuilding the data, `bun run data:pack` packs it and prints the release command. Publish that release, then commit `data.lock.json`.

The deploy needs 2 repository secrets, `CLOUDFLARE_API_TOKEN` (Cloudflare Pages: Edit) and `CLOUDFLARE_ACCOUNT_ID`. From a laptop, `bun run deploy:preview` and `bun run deploy:live` run the same checks and deploy directly.

2 more workflows watch the sources. `alsa-check.yml` reads ALSA's data every Monday and opens an issue when lines, stops, fares or timetables change, or when ALSA stops answering. `facebook-check.yml` reads ALSA's and Amalway's Facebook posts on the 1st of each month and opens an issue when there are new ones.

Installed copies download only the files that changed (`precache.json` has a fingerprint per file). A new version takes over while the app opens, or shows a "new version" message if it's already open, so a trip in progress keeps its files. Settings shows the version. The build fails if the first visit grows past 11 MiB or the whole offline copy past 30.

## Something wrong?

A stop in the wrong place or a line that changed: tap *Signaler une erreur* on that line or stop, no account needed. For anything else, [open an issue](https://github.com/zkousama/tobis/issues). Streets, stops and most places come from OpenStreetMap, so a fix made there reaches Tobis with the next data build.

## Licence

The code is MIT (see `LICENSE`). The data keeps the licences listed above.
