import "./app/crashwatch.ts"; // first, so it hears what breaks while the rest loads
import { closeStreet } from "./views/street.ts";
import { dist } from "./geo.ts";
import "./style.css";
import "./theme.ts"; // applies the saved theme before anything is built, as before
import { Router, type WalkFn } from "./router.ts";
import { getLang, t } from "./i18n.ts";
import { h } from "./ui/dom.ts";
import { loadWalkGraph } from "./walk.ts";
import { registerOffline } from "./offline.ts";
import { walkPace } from "./pace.ts";
import { base, bmap, CITY, current, net, nm, ride, router, search, setAppVersion, setBmap, setNet, setNoMap, setOfflineMB, setRender, setRide, setRouter, state, phrase } from "./app/state.ts";
import { handle, locateBtn, mapEl, mapNote, offlineBanner, offlineText, onOfflineProgress, settingsBtn, sheet, sheetBody } from "./app/chrome.ts";
import { go, setSheet } from "./app/nav.ts";
import { relocateOnReturn, watchLocationPermission } from "./app/location.ts";
import { clearTripState, handleShare, plan, restoreFromHash, setEndpoint } from "./app/plan.ts";
import { departuresAt, previewTrip } from "./views/common.ts";
import { planner, searchBody } from "./views/search.ts";
import { homeBody } from "./views/home.ts";
import { resultsBody } from "./views/results.ts";
import { pickStopBody, tripPanelOpen } from "./views/tripopts.ts";
import { tripBody } from "./views/trip.ts";
import { rideBody } from "./views/ride.ts";
import { flush as flushTimes } from "./triptimes.ts";
import { flush as flushReports } from "./reports.ts";
import { countOpen } from "./opens.ts";
import { crashed, flush as flushCrashes, setCrashVersion, where } from "./crashes.ts";
import { lineBody, linesBody, pointBody, stopBody } from "./views/lines.ts";
import { aboutBody } from "./views/settings.ts";
import { helpBody } from "./views/help.ts";
import "./app/install.ts"; // listens for the browser's install prompt
// The map library is the heaviest part: start fetching it right away, in parallel.
const mapModule = import("./map.ts");

async function boot() {
  sheetBody.replaceChildren(h("div", { class: "loading" }, h("div", { class: "spinner" }), h("p", { class: "muted" }, t("loadingLines"))));
  performance.mark("boot");
  const res = await fetch(`${base}data/${CITY}.json`);
  performance.mark("fetched");
  setNet(await res.json());
  performance.mark("parsed");
  setRouter(new Router(net)); // straight-line walking until the street graph is in
  router.setWalkSpeed(walkPace());
  // Street walking, loaded from the start: a trip opened from a link waits for it (up to 3 s), so the
  // numbers on screen are the street ones from the first draw and never change under the rider.
  let walkIn = false;
  let plannedWithout = false;
  let walkLoaded: WalkFn | undefined;
  const walkReady = loadWalkGraph(`${base}data/${CITY}-walk.bin${import.meta.env.PROD ? ".gz" : ""}`)
    .then((walk: WalkFn) => {
      router.setWalk(walk);
      walkLoaded = walk;
      if (bmap) bmap.walkFn = walk;
      walkIn = true;
      // Only a plan made before the streets came in (after the 3 s wait) is redone.
      if (plannedWithout && current().name === "results" && state.from && state.to) plan();
    })
    .catch(() => {});
  performance.mark("router");
  render(); // the planner is usable before the map has drawn
  performance.mark("rendered");
  watchLocationPermission();
  relocateOnReturn();
  fetch(`${base}precache.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { files: string[]; sizes?: number[]; later?: string[]; version?: string } | null) => {
      const later = new Set(j?.later);
      const mb = (pick: (f: string) => boolean) => Math.round((j?.sizes ?? []).reduce((a, b, i) => a + (pick(j!.files[i]) ? b : 0), 0) / 1048576);
      if (j?.sizes) setOfflineMB(mb(() => true), mb((f) => later.has(f)));
      if (j?.version) {
        setAppVersion(j.version.slice(0, 7));
        setCrashVersion(j.version.slice(0, 7));
      }
      // Settings opened before this arrived: its version line and size fill in.
      if (current().name === "about") render();
    })
    .catch(() => {});
  // Say what still works when the signal goes, once each time it happens.
  const signal = () => (offlineBanner.hidden = navigator.onLine);
  addEventListener("offline", signal);
  addEventListener("online", signal);
  signal();
  // Ride times the rider chose to share, reports and crashes, kept while offline: sent now, and when the signal comes back.
  void flushTimes();
  void flushReports();
  void countOpen();
  void flushCrashes();
  addEventListener("online", () => (void flushTimes(), void flushReports(), void countOpen(), void flushCrashes()));
  try {
    const { BusMap } = await mapModule;
    const map = new BusMap(mapEl, net, getLang(), {
      onStop: (s) => go({ name: "stop", stop: s }),
      onLine: (l) => go({ name: "line", line: l, variant: 0 }),
      onPoint: (ll) => {
        if (state.pickOnMap) {
          const field = state.pickOnMap;
          state.pickOnMap = undefined;
          setEndpoint(field, { ll, label: phrase("pointOnMap"), kind: "map" });
          return;
        }
        go({ name: "point", ll });
      },
    });
    setBmap(map);
    if (walkLoaded) map.walkFn = walkLoaded;
    await map.ready;
  } catch (err) {
    withoutMap(err);
  }
  if (state.me) bmap?.setMe(state.me.ll, state.me.acc);
  // Redraw so the screen's map layers appear, except mid-search: that would erase what the rider is typing.
  if (current().name !== "search") render();
  // Switching versions reloads the page: fine while the app is just opening, not mid-search or mid-ride.
  registerOffline(onOfflineProgress, t, () => performance.now() < 15000 && ["home", "results"].includes(current().name));
  (window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 300)))(() => search());
  await Promise.race([walkReady, new Promise((r) => setTimeout(r, 3000))]);
  plannedWithout = !walkIn;
  if (!(await handleShare())) restoreFromHash();
}

/** The map can't start (a computer or phone with no WebGL): the app says so in its place and goes on without it. */
function withoutMap(err: unknown) {
  console.warn("no map:", err);
  // MapLibre's own message is a list of settings in quotes, which the count takes out: said plainly instead.
  if (/Failed to initialize WebGL/.test(String(err))) void crashed(new Error("no WebGL, so no map"), "start");
  else void crashed(err, where(err) ?? "start");
  setBmap(undefined);
  setNoMap();
  state.pickOnMap = undefined;
  mapEl.replaceChildren(mapNote);
  locateBtn.hidden = true;
}

// ---------- rendering ----------
/** A short page (a stop, no route) rests at its content's height, up to the usual half, with no empty band. */
function fitToContent() {
  if (innerWidth >= 900) return;
  const top = sheet.getBoundingClientRect().top;
  // The content's own end (scrollHeight is the body's height when the content is shorter).
  const last = Math.max(...[...sheetBody.children].map((c) => c.getBoundingClientRect().bottom));
  const bottom = last - top + 24;
  if (bottom < innerHeight * 0.62) document.documentElement.style.setProperty("--sheet-half", `${Math.round(bottom)}px`);
}
/** The Trip sheet rests just under the last timeline row it can show whole, keeping 280px of map. */
function foldBetweenRows() {
  if (innerWidth >= 900) return;
  const top = sheet.getBoundingClientRect().top - sheetBody.scrollTop;
  const room = innerHeight - 280;
  let best = 0;
  const rows = [...sheetBody.querySelectorAll(".trip-start, .tl")];
  rows.forEach((el, i) => {
    // 16px under the row, but never into the next one: none of it shows above the fold.
    const next = rows[i + 1]?.getBoundingClientRect().top;
    const bottom = Math.min(el.getBoundingClientRect().bottom + 16, next ?? Infinity) - top;
    if (bottom <= room && bottom > best) best = bottom;
  });
  if (best > innerHeight * 0.4) document.documentElement.style.setProperty("--sheet-half", `${Math.round(best)}px`);
}
function render() {
  // The lines are still on their way (Settings tapped early, or the browser's install offer): the loading
  // screen stays, and the screen asked for is drawn once they're here.
  if (!net) return;
  const v = current();
  document.title = t("appName");
  // The pieces that live outside the sheet body follow a language change too.
  settingsBtn.lastElementChild!.textContent = t("menuLabel");
  offlineBanner.lastElementChild!.textContent = offlineText();
  handle.setAttribute("aria-label", t("sheetResize"));
  locateBtn.setAttribute("aria-label", t("myLocation"));
  mapEl.setAttribute("aria-label", t("mapLabel"));
  mapNote.lastElementChild!.textContent = t("noMap");
  // MapLibre makes its canvas a second "Map" landmark: inside ours it's the part you pan with the keys.
  const canvas = mapEl.querySelector(".maplibregl-canvas");
  canvas?.setAttribute("role", "application");
  canvas?.setAttribute("aria-label", t("mapLabel"));
  sheetBody.replaceChildren();
  sheet.className = `sheet view-${v.name}`;
  document.documentElement.style.removeProperty("--sheet-half");
  ride?.stop();
  setRide(undefined);
  bmap?.setGuidance(v.name === "ride");
  if (v.name !== "ride") {
    bmap?.setWaitTag();
    bmap?.setMeWalk();
  }
  closeStreet();
  if (v.name !== "trip" && v.name !== "results" && v.name !== "ride") bmap?.clearTrip();
  if (v.name !== "line") bmap?.clearFocus();
  // Home's nearby stops are Home's own: drawn by its body, gone everywhere else.
  if (v.name !== "home") bmap?.setNearStops([]);
  bmap?.focusStop();
  bmap?.showNetwork(["home", "lines", "stop", "point", "search"].includes(v.name));
  switch (v.name) {
    case "home":
      // Back on home after a trip: start fresh, as a maps app does.
      if (state.journeys.length || state.boardStop !== undefined) clearTripState();
      setSheet(state.sheet === "full" ? "half" : state.sheet);
      sheetBody.append(planner("home"), homeBody());
      bmap?.setPins(state.from?.ll, state.to?.ll);
      if (state.me && !state.to) bmap?.centreOnce(state.me.ll);
      break;
    case "search":
      setSheet("full");
      sheetBody.append(planner("search", v.field), searchBody(v.field));
      break;
    case "results":
      // Changing the time or the options keeps their panel open, and the room it was given.
      setSheet(tripPanelOpen() ? "full" : "half");
      sheetBody.append(planner("results"), resultsBody());
      // No route (or already there): the sheet is its message, with no empty band under it.
      if (!tripPanelOpen() && sheetBody.querySelector(".empty-state")) fitToContent();
      if (state.journeys[0]) previewTrip(0);
      else {
        bmap?.setPins(state.from?.ll, state.to?.ll);
        // Already there: the neighbourhood, with its names, not one street.
        if (state.from && state.to && dist(state.from.ll, state.to.ll) < 80) bmap?.flyTo(state.from.ll, 15);
      }
      break;
    case "trip":
      try {
        localStorage.setItem("tripsSeen", String((Number(localStorage.getItem("tripsSeen")) || 0) + 1));
      } catch {}
      setSheet("half");
      sheetBody.append(tripBody(v.index));
      foldBetweenRows();
      previewTrip(v.index);
      break;
    case "ride":
      // Half height: the sign, the stops left and where to get off must all show (peek cut them off).
      setSheet("half");
      sheetBody.append(rideBody(v.index));
      previewTrip(v.index);
      break;
    case "lines":
      setSheet("full");
      sheetBody.append(linesBody());
      break;
    case "line":
      setSheet("half");
      sheetBody.append(lineBody(v.line, v.variant));
      bmap?.showLine(v.line, v.variant);
      break;
    case "stop":
      setSheet("half");
      sheetBody.append(stopBody(v.stop));
      fitToContent();
      bmap?.flyTo(net.stops[v.stop].ll, 15);
      // Every line the page lists, drawn in its colour: the map says what the list says.
      bmap?.showStopLines(departuresAt(v.stop, new Date()).map((d) => ({ li: d.li, vi: d.vi })));
      {
        // In the colour of the first line that stops here.
        const li = net.lines.findIndex((l) => l.variants.some((x) => x.stops.includes(v.stop)));
        bmap?.focusStop(net.stops[v.stop].ll, li >= 0 ? net.lines[li].colour : undefined, nm(net.stops[v.stop].n));
      }
      break;
    case "point":
      setSheet("half");
      sheetBody.append(pointBody(v.ll));
      bmap?.setPins(undefined, v.ll);
      break;
    case "about":
      setSheet("full");
      sheetBody.append(aboutBody());
      break;
    case "help":
      setSheet("full");
      sheetBody.append(helpBody(v.section));
      break;
    case "pickStop":
      setSheet("full");
      sheetBody.append(pickStopBody(v.which));
      break;
  }
}
setRender(render);

boot().catch((err) => {
  console.error(err);
  void crashed(err, "start");
  sheetBody.replaceChildren(h("p", { class: "notice" }, String(err)));
});
