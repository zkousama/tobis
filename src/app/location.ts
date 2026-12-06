import { dist, type LngLat } from "../geo.ts";
import { t } from "../i18n.ts";
import { bmap, current, meEndpoint, render, state } from "./state.ts";
import { flash, toast } from "./chrome.ts";

// ---------- location ----------
export const LOC_ERRORS = { 1: "locDenied", 2: "locOff", 3: "locTimeout" } as const;
export function locate(fly: boolean, quiet = false): Promise<LngLat | undefined> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      if (!quiet) flash(t("locOff"));
      return resolve(undefined);
    }
    if (fly) flash(t("locating"), 12000);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const ll: LngLat = [p.coords.longitude, p.coords.latitude];
        state.me = { ll, acc: p.coords.accuracy, at: Date.now() };
        state.locPerm = "granted";
        // A trip from "my location" follows the rider: they may have moved since it was planned.
        if (state.from?.kind === "me" && dist(state.from.ll, ll) > MOVED) {
          state.from = meEndpoint(ll);
          if (current().name === "results") fromMoved();
        }
        bmap?.setMe(ll, p.coords.accuracy);
        if (fly) bmap?.flyTo(ll, 16);
        // Home opens on the rider, once: the map above the sheet shows where they are.
        else if (current().name === "home" && !state.to) bmap?.centreOnce(ll);
        toast.classList.remove("show");
        if (current().name === "home" || current().name === "search") refreshPlanner();
        resolve(ll);
      },
      (err) => {
        if (err.code === 1) state.locPerm = "denied";
        if (!quiet) flash(t(LOC_ERRORS[err.code as 1 | 2 | 3] ?? "noGps"), 6000);
        resolve(undefined);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
/** If location is already allowed, find the user quietly so "from" is ready. */
export function watchLocationPermission() {
  if (!navigator.permissions?.query) {
    state.locPerm = "unsupported";
    return;
  }
  navigator.permissions
    .query({ name: "geolocation" })
    .then((p) => {
      state.locPerm = p.state;
      if (p.state === "granted") locate(false, true);
      p.onchange = () => {
        state.locPerm = p.state;
        if (p.state === "granted") locate(false, true);
        if (current().name === "home") render();
      };
      if (current().name === "home") render();
    })
    .catch(() => (state.locPerm = "unsupported"));
}
/** A fix older than this is where the rider was, not where they are. */
export const FRESH_MS = 2 * 60_000;
const MOVED = 50;
export const freshMe = (now = Date.now()) => (state.me && now - state.me.at < FRESH_MS ? state.me : undefined);
/** Where the rider is now: a recent fix, else a new one; never an old one. */
export async function here(): Promise<LngLat | undefined> {
  return freshMe()?.ll ?? (await locate(false));
}
/** Back in the app after a while: find the rider again, quietly, if they allowed it. */
export function relocateOnReturn() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.locPerm === "granted" && !freshMe()) locate(false, true);
  });
}
export let fromMoved = () => {};
export const setFromMoved = (f: () => void) => (fromMoved = f);
export let refreshPlanner = () => {};
export const setRefreshPlanner = (f: () => void) => (refreshPlanner = f);
