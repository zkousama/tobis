import { detectLang, setLang, t } from "../i18n.ts";
import { h, icon } from "../ui/dom.ts";
import { askForMap, onConnection, saveMap, type MapSaved, type OfflineProgress } from "../mapsave.ts";
import { standalone } from "../device.ts";
import { current, noMap, render, state } from "./state.ts";
import { go, setSheet, userOpenedSheet } from "./nav.ts";
import { locate } from "./location.ts";

// The page's fixed pieces (map, sheet, menu button, locate button, toast),
// the offline download bar, and the snackbar.
setLang(detectLang());
export const app = document.getElementById("app")!;
app.replaceChildren();

// Landmarks, so screen readers can jump between the map and the panel.
// The map's one landmark: this box, which holds the canvas, the pins and the credits.
export const mapEl = h("div", { id: "map", role: "region", "aria-label": t("mapLabel") });
// Where the map would be, when it can't start.
export const mapNote = h("p", { class: "map-note" }, icon.mapOff(), h("span", null, t("noMap")));
export const sheetBody = h("div", { class: "sheet-body" });
export const handle = h("button", { class: "sheet-handle", "aria-label": t("sheetResize"), "aria-expanded": "false" });
export const sheet = h("main", { class: "sheet", "data-size": state.sheet }, handle, sheetBody);
// The map gets the screen: one settings button, no title bar.
export const settingsBtn = h("button", { class: "map-btn", onclick: () => go({ name: "about" }) }, icon.menu(), h("span", { class: "map-btn-label" }, t("menuLabel")));
export const topbar = h("header", { class: "topbar" }, settingsBtn);
// While the offline copy downloads: a thin bar along the top of the sheet.
export const progressBar = h("div", { class: "sheet-progress", hidden: true, role: "progressbar", "aria-label": t("downloading") });
sheet.prepend(progressBar);
// No signal: a steady line at the top of the sheet for as long as it lasts.
export const offlineBanner = h("p", { class: "offline-banner", role: "status", hidden: true }, icon.offline(), h("span", null, t("offlineNow")));
sheet.insertBefore(offlineBanner, sheetBody);
// What a screen reader should say during a ride when the app's own voice is off: hidden, read aloud on change.
export const srLive = h("p", { class: "sr-only", role: "status", "aria-live": "polite" });
sheet.insertBefore(srLive, sheetBody);
export const locateBtn = h("button", { class: "fab fab-locate", "aria-label": t("myLocation"), onclick: () => locate(true) }, icon.locate());
export const toast = h("div", { class: "toast", role: "status" });
app.append(mapEl, topbar, locateBtn, sheet, toast);

// ---------- offline copy ----------
export let offline: { done: number; total: number; map?: MapSaved } = { done: 0, total: 0 };
let mapTried = false; // once per connection, so a download that fails isn't started over and over
export function onOfflineProgress({ done, total, map = offline.map }: OfflineProgress) {
  const was = offline;
  offline = { done, total, map };
  const complete = done >= total && map !== "saving";
  progressBar.hidden = complete;
  progressBar.style.setProperty("--p", `${Math.floor((done / Math.max(1, total)) * 100)}%`);
  offlineBanner.lastElementChild!.textContent = offlineText();
  // Say it once, when it becomes true; after that it's in Settings.
  if (complete && map === "yes" && was.total > 0 && (was.done < was.total || was.map === "saving")) flash(t("offlineReady"), 4000);
  if (map === "no" && !noMap && !mapTried && navigator.onLine && !askForMap(standalone())) {
    mapTried = true;
    saveMap();
  }
  if (current().name === "about" || (current().name === "home" && was.map !== map)) render();
}
onConnection(() => {
  mapTried = false;
  if (offline.map === "no") onOfflineProgress(offline);
});
/** What still works with no signal: everything, but only the main streets when the map isn't saved. */
export const offlineText = () => t(offline.map === "no" && !noMap ? "offlineNoMap" : "offlineNow");
/** The rider is asked to save the map: it isn't there, and saving it may use their mobile data. */
export const mapOffered = () => offline.map === "no" && !noMap && askForMap(standalone());

export let toastTimer = 0;
export function flash(msg: string, ms = 5000) {
  // A snackbar: one at a time, just above the sheet; over the sheet's foot when the sheet is pulled up
  // (above it would put it under the status bar).
  const sh = sheet.getBoundingClientRect().height;
  const above = innerWidth >= 900 ? 24 : sh > innerHeight * 0.6 ? 16 : sh + 12;
  toast.style.bottom = above === 16 ? "calc(env(safe-area-inset-bottom) + 16px)" : `${above}px`;
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), ms);
}

// ---------- bottom sheet drag ----------
{
  let startY = 0;
  let startH = 0;
  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    startY = e.clientY;
    startH = sheet.getBoundingClientRect().height;
    handle.setPointerCapture(e.pointerId);
    sheet.classList.add("dragging");
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    sheet.style.height = `${Math.max(90, Math.min(innerHeight * 0.92, startH + (startY - e.clientY)))}px`;
  });
  const end = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    sheet.classList.remove("dragging");
    const moved = startY - e.clientY;
    const hgt = sheet.getBoundingClientRect().height / innerHeight;
    sheet.style.height = "";
    if (Math.abs(moved) < 6) setSheet(state.sheet === "peek" ? "half" : state.sheet === "half" ? "full" : "peek");
    else setSheet(hgt > 0.7 ? "full" : hgt > 0.3 ? "half" : "peek");
    if (state.sheet === "full") userOpenedSheet();
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}
