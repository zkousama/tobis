import { fmtMinutes, sep, t } from "../i18n.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { bmap, current, mapMB, net, nm, offlineMB, render, router, state, vTo, towardTo } from "../app/state.ts";
import { mapOffered } from "../app/chrome.ts";
import { saveMap } from "../mapsave.ts";
import type { Names } from "../network.ts";
import { dist, type LngLat } from "../geo.ts";
import { departuresAt, endsEl } from "./common.ts";
import { canInstall, install } from "../app/install.ts";
import { isIos } from "../device.ts";
import { go } from "../app/nav.ts";
import { locate } from "../app/location.ts";
import { planUsual, recents, setEndpoint, usualTrips } from "../app/plan.ts";

export function homeBody() {
  const rec = recents();
  const brt = net.lines.findIndex((l) => l.brt);
  let dismissed = false, mapDismissed = false;
  try {
    dismissed = localStorage.getItem("installDismissed") === "1";
    mapDismissed = localStorage.getItem("mapDismissed") === "1";
  } catch {}
  // One look for everything under the search field: rows, like the search list.
  const row = (onclick: () => void, lead: Node, main: (Node | null)[], end: Node | null = icon.chevron()) =>
    h("li", null, h("button", { class: "row", onclick }, lead, h("span", { class: "row-main" }, ...main), end));

  // Location: asked once, with a reason, rather than a surprise browser prompt.
  const locRow =
    !state.me && state.locPerm !== "granted"
      ? h("ul", { class: "list" }, row(() => locate(true), h("span", { class: "row-icon accent" }, icon.locate()), [h("span", null, t("useMyLocation")), state.locPerm === "denied" ? h("small", { class: "muted" }, t("locDenied")) : null], null))
      : null;

  let tripsSeen = 0;
  try {
    tripsSeen = Number(localStorage.getItem("tripsSeen")) || 0;
  } catch {}
  // Offered after the app has been useful once, never on first open. Dismissed for good with the cross.
  const installBanner =
    canInstall() && !dismissed && tripsSeen > 0
      ? h(
          "div",
          { class: "install-banner" },
          h("span", { class: "row-main" }, h("strong", null, t("installCard")), offlineMB ? h("small", { class: "muted" }, t("installSub", offlineMB)) : null),
          h("button", { class: "btn btn-small btn-primary", onclick: install }, t("installNow")),
          h(
            "button",
            {
              class: "icon-btn",
              "aria-label": t("later"),
              onclick: () => {
                try {
                  localStorage.setItem("installDismissed", "1");
                } catch {}
                render();
              },
            },
            icon.close(),
          ),
        )
      : null;


  // On mobile data (or a phone that doesn't say), the map's streets are saved only when the rider wants them.
  // An iPhone keeps an installed app's files apart from the browser's: there, installing is offered first.
  const mapBanner =
    mapOffered() && !mapDismissed && !(isIos && installBanner)
      ? h(
          "div",
          { class: "install-banner" },
          h("span", { class: "row-main" }, h("strong", null, t("saveMapCard")), mapMB ? h("small", { class: "muted" }, t("megabytes", mapMB)) : null),
          h("button", { class: "btn btn-small btn-primary", onclick: () => saveMap(true) }, t("saveMapNow")),
          h(
            "button",
            {
              class: "icon-btn",
              "aria-label": t("later"),
              onclick: () => {
                try {
                  localStorage.setItem("mapDismissed", "1");
                } catch {}
                render();
              },
            },
            icon.close(),
          ),
        )
      : null;

  const brtLine = brt >= 0 ? net.lines[brt] : undefined;
  const usual = usualTrips();
  return h(
    "div",
    { class: "home" },
    locRow,
    mapBanner ?? installBanner,
    usual.length
      ? h(
          "div",
          { class: "section" },
          h("h3", { class: "section-title label" }, t("usualTrips")),
          h(
            "ul",
            { class: "list usual" },
            usual.map((u) =>
              row(() => planUsual(u), h("span", { class: "row-icon accent" }, icon.bus()), [
                h("span", null, nm(u.to.label)),
                h("small", { class: "muted" }, `${t("fromWord")} ${u.from.kind === "me" ? t("whereIAm") : nm(u.from.label)}`),
              ]),
            ),
          ),
        )
      : null,
    rec.length
      ? h(
          "div",
          { class: "section" },
          h("h3", { class: "section-title label" }, t("recent")),
          h(
            "ul",
            { class: "list" },
            // Named as the map names the place now, in the reader's language (a recent place is stored in Latin).
            rec.slice(0, 3).map((ep) => row(() => setEndpoint("to", ep), h("span", { class: "row-icon" }, icon.clock()), [h("span", null, nm(placeNames(ep.label, ep.ll))), ep.sub ? h("small", { class: "muted" }, nm(placeNames(ep.sub))) : null])),
          ),
        )
      : null,
    nearSection(),
    h(
      "div",
      { class: "section" },
      h("h3", { class: "section-title label" }, t("lines")),
      h(
        "ul",
        { class: "list" },
        brtLine
          ? row(() => go({ name: "line", line: brt, variant: 0 }), lineBadge("BHNS", brtLine.colour), [
              endsEl(brtLine.variants[0]),
              brtLine.headway ? h("small", { class: "muted" }, t("noteWait", brtLine.headway)) : null,
            ])
          : null,
        row(() => go({ name: "lines" }), h("span", { class: "row-icon" }, icon.bus()), [h("span", null, t("allLines")), h("small", { class: "muted" }, t("nLines", net.lines.length))]),
      ),
    ),
    h("button", { class: "cta", onclick: () => go({ name: "help" }) }, h("span", { class: "plus" }, "?"), t("helpLink")),
  );
}

/** A stored name, as the map's own place of that name has it (its Arabic too), when there is one nearby. */
function placeNames<T extends Names | string | undefined>(n: T, ll?: LngLat): T | Names {
  if (!n || typeof n === "string" || !n.d) return n;
  const p = net.places.find((x) => x.n.d === n.d && (!ll || dist(x.ll, ll) < 3000));
  return p ? p.n : n;
}

/**
 * Near you: the 2 closest stops you can board at (one per name, within 800 m), how far on foot, and under
 * each the first 2 lines in the stop page's order, with when or how often they come. Redrawn every minute
 * while Home shows. No section without a position the rider allowed.
 */
let nearTimer = 0;
function nearSection(): HTMLElement | null {
  clearInterval(nearTimer);
  if (!state.me) {
    bmap?.setNearStops([]);
    return state.locPerm === "granted" ? section(h("p", { class: "near-empty muted" }, t("locating"))) : null;
  }
  const seen = new Set<string>();
  const near = router
    .stopsNear(state.me.ll, 800)
    .filter((x) => {
      const k = net.stops[x.stop].n.d ?? String(x.stop);
      if (seen.has(k) || !departuresAt(x.stop).length) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 2);
  // Both directions of a named stop get a stop mark, and one tag with the lines that stop there.
  bmap?.setNearStops(
    near.map((x) => {
      const s = net.stops[x.stop];
      const both = net.stops.map((o, i) => ({ o, i })).filter(({ o }) => o === s || (o.n.d === s.n.d && dist(o.ll, s.ll) < 150));
      const refs = new Map<string, string>();
      for (const { i } of both) for (const d of departuresAt(i)) {
        const l = net.lines[d.li];
        refs.set(l.brt ? "BHNS" : l.ref, l.colour);
      }
      const lines = [...refs].map(([ref, colour]) => ({ ref, colour }));
      return { stops: both.map(({ o }) => o.ll), lines: lines.slice(0, 3), more: Math.max(0, lines.length - 3), open: () => go({ name: "stop", stop: x.stop }) };
    }),
  );
  const el = section(
    near.length
      ? h(
          "ul",
          { class: "list near-you" },
          near.map((x) => {
            const deps = departuresAt(x.stop);
            const shown = deps.slice(0, 2);
            const walk = `${fmtMinutes((x.crow * 1.3) / 1.25)} ${t("walkMin")}`;
            const more = deps.length > shown.length ? t("nLines", deps.length) : null;
            const open = () => go({ name: "stop", stop: x.stop });
            return h(
              "li",
              null,
              h("button", { class: "row", onclick: open }, h("span", { class: "row-icon" }, icon.stop()), h("span", { class: "row-main" }, h("span", null, nm(net.stops[x.stop].n)), h("small", { class: "muted" }, [walk, more].filter(Boolean).join(sep()))), icon.chevron()),
              h(
                "ul",
                { class: "near-deps" },
                shown.map((d) => {
                  const l = net.lines[d.li];
                  return h(
                    "li",
                    null,
                    h(
                      "button",
                      { class: "near-dep", onclick: open },
                      lineBadge(l.brt ? "BHNS" : l.ref, l.colour),
                      h(
                        "span",
                        { class: "near-dep-main" },
                        h("span", { class: "near-dep-to" }, towardTo(vTo(l.variants[d.vi]))),
                        // One sentence with the figure in bold: "about every 20 min".
                        (() => {
                          // Only a published frequency or an estimated pass: no figure no source gives.
                          if (d.inMin === undefined && !l.headway) return null;
                          const [a, b] = t(d.inMin !== undefined ? "etaIn" : "etaEvery", "\u0000").split("\u0000");
                          return h("span", { class: "near-dep-eta" }, a, h("b", null, fmtMinutes((d.inMin ?? d.every) * 60)), b);
                        })(),
                      ),
                    ),
                  );
                }),
              ),
            );
          }),
        )
      : h("p", { class: "near-empty muted" }, t("noStopNear")),
  );
  nearTimer = window.setInterval(() => {
    if (current().name !== "home" || !el.isConnected) return clearInterval(nearTimer);
    const next = nearSection();
    if (next) el.replaceWith(next);
  }, 60_000);
  return el;
}
function section(body: HTMLElement) {
  return h("div", { class: "section near" }, h("h3", { class: "section-title label" }, t("nearYou")), body);
}
