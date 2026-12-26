# Keeping the data right

How facts get into Tobis beyond the automatic feeds, and what riders send back. The rules for settling sources are in the [README](../README.md#data).

## Claims

Feeds (ALSA's data, OpenStreetMap, Amalway) give claims automatically. Announcements, press and rider reports go in [`data/council/claims.json`](../data/council/claims.json) by hand, each with its source, date and link. `scripts/council.mjs` reads both at build time and writes [`data/reports/council.md`](../data/reports/council.md): each verdict, its reason, and the sources that disagreed.

A change with no value yet ("fares went up", amounts unknown) is watched and kept out of the app.

## Operator posts

ALSA and Amalway announce changes on Facebook, which has no open feed. The posts come in through an inbox:

1. `bun run council:fetch` reads both pages through Apify (needs `APIFY_TOKEN`), 3 months at a time, since a logged-out read only reaches part of a page. Or drop an export of the posts (JSON with each post's text, link, date and pictures), or a single post's text, into `data/council/inbox/`.
2. `bun run council:inbox` skips posts the claims already cite and writes a draft for each new one: the lines, stops, dates and prices it mentions, with its link and pictures.
3. Fare grids and maps are pictures, so a person reads them and fills in the draft's TODOs.
4. `node scripts/inbox.mjs --approve <draft>` adds its claims. Drafts with a TODO left are refused.
5. Posts with nothing for the data (a night service for a match, a student card) are set aside with `node scripts/inbox.mjs --ignore <draft> "why"`, so they don't come back.

The inbox, drafts and kept evidence stay on the machine (gitignored). The claims keep each post's link.

## Lines the operator's site doesn't show yet

Announced lines and route changes are drawn in [`data/council/routes.json`](../data/council/routes.json). Each stop is an existing stop, pinned by id and name, so the build stops if either changes. Stops nobody has mapped are kept by name. In the app such a line says its route is approximate and lists the stops that aren't on the map yet. Once the operator's data lists the line, the drawn one is dropped. Announced lines with no route at all are listed at the end of the council report.

Where OpenStreetMap's bus routes are incomplete, the build says so in `data/reports/agadir.json`, and `scripts/osm-draft-trambus.mjs` writes a JOSM file with the Trambus routes for review and upload.

## Ride times from riders

Nobody publishes how long Agadir's buses take, so riders can measure it. *Share my ride times* is in Settings and off by default. The first finished ride asks once, and only a yes turns it on.

- With it on, ride mode notes when the bus passes each stop and how long the rider waited. It sends the line, the direction, 2 stop ids, the seconds, the day and the hour. Positions, accounts and device ids stay on the phone.
- A Pages Function ([`functions/api/times.js`](../functions/api/times.js)) keeps them in a D1 database. Records that look like GPS trouble or walking are dropped on the phone and again on the server.
- `GET /api/times` gives medians only, where at least 5 rides on 3 different days agree, and only with the project's key (`TIMES_KEY`, a secret on the Pages project).
- `TIMES_KEY=... bun run council:times` saves them for the build, which compares them with its estimates in `data/reports/measured.md`. That report and the times stay off git.

The app keeps its estimates until enough rides are in. Without the database the endpoint answers 503 and phones keep their times for later.

## Reports from riders

*Signaler une erreur*, on a line or a stop, asks what's wrong (the bus didn't come, the stop has moved, the route is wrong, something else), takes an optional sentence of up to 500 characters, and sends. There's no account.

- A report carries the choice, the line's ref or the stop's id, the sentence, the day and the app's version. The table has no column for an IP, a device or a position.
- With no signal the report waits on the phone and goes when the signal is back.
- [`functions/api/reports.js`](../functions/api/reports.js) drops anything malformed or too long and keeps the rest in the same D1 database.
- `TIMES_KEY=... bun run council:reports` saves them to `data/council/reports.json`, with a summary in `data/reports/reports.md`, both off git.

A report changes nothing by itself. The ones that hold up go into `claims.json` by hand, as rider claims. The GitHub [correction form](https://github.com/zkousama/tobis/issues/new?template=data-correction.yml) is linked from Settings too.

## How many people use it

Once a day, a phone that opens the app adds 1 to that day's count ([`functions/api/opens.js`](../functions/api/opens.js)), with the app's language and whether it's the installed app. There's no row per phone, so a phone that opens it on 3 days counts 3. `TIMES_KEY=... bun run usage` prints the counts.

## What breaks

When something in the app breaks, the phone says what and where in the code, once a day for each ([`functions/api/crashes.js`](../functions/api/crashes.js)). It's the error's own words with quoted text, addresses and numbers taken out, the kind of browser ("iOS 17") and the app's version. There's no row per phone. `TIMES_KEY=... bun run crashes` lists them, latest first.

## Checking walks

`bun run check:walks` walks 400 routes between places near stops, the same ones each time. It fails when a walk's metres aren't those of the line drawn, or when it turns back on itself. After a change to the street graph, compare with the one before: `bun run check:walks --against=data-pack/<older pack>.tar.gz` also fails on a walk that lost its streets or got over 20 % longer.

## The street snapshot

The walking graph is built from `data/raw/agadir/roads.json` (39 MB, not in git). `fetch-osm.mjs` downloads today's streets, not the same ones, so the snapshot in use is kept as a release:

```sh
gh release download osm-roads-2026-11-03 --pattern "*.tar.gz" --output - | tar -xz
```

## Setting up the database

Once, with wrangler:

```sh
wrangler d1 create tobis-times
wrangler d1 execute tobis-times --remote --file migrations/0001_times.sql
wrangler d1 execute tobis-times --remote --file migrations/0002_reports.sql
wrangler d1 execute tobis-times --remote --file migrations/0003_opens.sql
wrangler d1 execute tobis-times --remote --file migrations/0004_crashes.sql
```

Then bind it to the Pages project as `DB`.

## Taxis

Only the airport's fixed taxi fares (published by ONDA) are shown.

Grands taxis have no published routes or fares, so they come from a list kept by hand, `data/taxis/agadir-grands-taxis.csv`. Each row is a stand (prefilled from OpenStreetMap) and one destination: fill in `to` and `price_dh` (per seat), add `to_lat`/`to_lon` if the destination stand isn't the town centre, and set `both_ways` to `no` for one-way routes. Rows without a price are left out. Rebuild with `node scripts/build-data.mjs agadir`.

Petits taxis need Agadir's official meter tariff in `cities/agadir.json` (`petitTaxi`: start, perKm, minFare, night, nightFrom, nightTo) before the app shows them.
