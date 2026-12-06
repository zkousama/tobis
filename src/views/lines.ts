import type { LngLat } from "../geo.ts";
import { fmtDistance, fmtMinutes, fmtStops, t, toArrow, sep } from "../i18n.ts";
import { visible } from "../ui/colour.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { fmtDH } from "../fares.ts";
import { net, nm, phrase, render, router, state, type Endpoint, vEnds, vTo } from "../app/state.ts";
import { go } from "../app/nav.ts";
import { catchBusHere, plan, setEndpoint } from "../app/plan.ts";
import { nextPasses } from "../passes.ts";
import { clock } from "./tripopts.ts";
import { header, lineNotices, linesAt, provenanceLine, reportButton, stopLine } from "./common.ts";

export function linesBody() {
  // One row per line: a fixed badge column, so every name starts at the same place.
  const rows = net.lines.map((l, li) => {
    const v = l.variants[0];
    const routable = l.variants.some((x) => x.stops.length >= 2);
    const fare = l.fare?.kind === "flat" ? fmtDH(l.fare.normal) : undefined;
    const title = l.brt ? `${t("brt")} · ${vEnds(v)}` : vEnds(v);
    // What a search matches: the number, the ends, and every stop's name.
    const words = [l.ref, l.brt ? t("brt") : "", ...l.variants.flatMap((x) => [vEnds(x), ...x.stops.map((s) => nm(net.stops[s].n))])].join(" ").toLowerCase();
    const li_ = h(
      "li",
      null,
      h(
        "button",
        { class: "row line-row", onclick: () => go({ name: "line", line: li, variant: 0 }) },
        h("span", { class: "badge-col" }, l.brt ? h("span", { class: "badge brt-tile", style: `--c:${l.colour}` }, icon.tram()) : lineBadge(l.ref, l.colour)),
        h("span", { class: "row-main" }, h("span", null, title), !routable ? h("small", { class: "muted" }, t("pathOnly")) : h("small", { class: "muted" }, fare ?? t("fareUnknown"))),
        icon.chevron(),
      ),
    );
    return { li_, words };
  });
  const list = h("ul", { class: "list" }, rows.map((r) => r.li_));
  const find = h("input", {
    type: "search",
    class: "find-line",
    placeholder: t("findLine"),
    "aria-label": t("findLine"),
    oninput: () => {
      const q = (find as HTMLInputElement).value.trim().toLowerCase();
      for (const r of rows) r.li_.hidden = !!q && !r.words.includes(q);
    },
  });
  return h("div", { class: "lines" }, header(t("allLines"), t("nLines", net.lines.length)), h("label", { class: "find-wrap" }, icon.search(), find), list);
}

export function lineBody(li: number, vi: number) {
  const l = net.lines[li];
  const v = l.variants[vi];
  const dirs =
    l.variants.length > 1
      ? h(
          "div",
          { class: "segmented", role: "tablist" },
          l.variants.map((x, i) =>
            h(
              "button",
              {
                class: i === vi ? "on" : "",
                role: "tab",
                "aria-selected": i === vi ? "true" : "false",
                onclick: () => {
                  state.stack[state.stack.length - 1] = { name: "line", line: li, variant: i };
                  render();
                },
                // Screen readers hear "direction Taghazout"; the eye sees the arrow.
                "aria-label": `${t("towards")} ${vTo(x)}`,
              },
              h("bdi", null, `${toArrow()} ${vTo(x)}`),
            ),
          ),
        )
      : null;
  // Two short lines: the line itself, then what it costs.
  const shape = [fmtStops(v.stops.length), fmtDistance(v.length), l.headway ? t("noteWait", l.headway) : null].filter(Boolean).join(sep());
  const cost = [l.fare?.kind === "flat" ? fmtDH(l.fare.normal) : null, l.fare?.kind === "flat" && l.fare.firstCard ? t("cardLine", fmtDH(l.fare.firstCard + l.fare.normal)) : null].filter(Boolean).join(sep());
  const facts = h("span", { class: "facts" }, h("span", { class: "facts-shape" }, shape), cost ? h("span", { class: "facts-cost" }, cost) : null);
  return h(
    "div",
    { class: "line" },
    // Badge, then what it is ("Trambus", "Line 3") over where it goes.
    header(h("span", { class: "head-line" }, lineBadge(l.ref, l.colour, "lg"), h("span", { class: "head-line-text" }, h("small", { class: "eyebrow" }, l.brt ? t("brt") : `${t("lineWord")} ${l.ref}`), h("span", null, vEnds(v)))), facts),
    dirs,
    lineNotices(l),
    v.inferred ? h("p", { class: "fine", style: "margin:0 0 8px" }, t("orderInferred")) : null,
    v.stops.length < 2
      ? h("p", { class: "notice" }, t("pathOnly"))
      : h(
          "ol",
          { class: "line-stops", style: `--c:${visible(l.colour)}` },
          v.stops.map((s, i) =>
            h(
              "li",
              { class: i === 0 || i === v.stops.length - 1 ? "end" : "" },
              h("button", { class: "row", onclick: () => go({ name: "stop", stop: s }) }, h("span", { class: "row-main" }, h("span", null, nm(net.stops[s].n)), stopLine(s, false)), icon.chevron()),
            ),
          ),
        ),
    provenanceLine(l),
  );
}

export function stopBody(si: number) {
  const s = net.stops[si];
  const serving: { li: number; vi: number }[] = [];
  // Only directions you can board here: one that ends at this stop goes nowhere from it.
  net.lines.forEach((l, li) => l.variants.forEach((v, vi) => { const at = v.stops.indexOf(si); if (at >= 0 && at < v.stops.length - 1) serving.push({ li, vi }); }));
  return h(
    "div",
    { class: "stop" },
    header(nm(s.n) || t("stop"), stopLine(si)),
    endpointButtons({ ll: s.ll, label: s.n, kind: "stop" }),
    state.from && state.to
      ? h(
          "div",
          { class: "actions two" },
          h("button", { class: "btn", onclick: () => ((state.boardStop = si), plan()) }, t("getOnHere")),
          h("button", { class: "btn", onclick: () => ((state.alightStop = si), plan()) }, t("getOffHere")),
        )
      : // No trip yet: walk here from where you are and take a bus from this stop, then say where to.
        h(
          "div",
          { class: "actions" },
          h(
            "button",
            { class: "btn btn-take", onclick: () => catchBusHere(si) },
            icon.bus(),
            h("span", { class: "btn-two-lines" }, h("span", null, t("takeBusHere")), h("small", null, t("takeBusHereSub"))),
          ),
        ),
    h("h3", { class: "section-title label" }, t("linesHere")),
    h(
      "ul",
      { class: "list" },
      serving.map(({ li, vi }) => {
        const l = net.lines[li];
        const v = l.variants[vi];
        // Like a maps app's stop card: the next passages, estimated where the line publishes its times.
        const passes = nextPasses(l, vi, v.stops.indexOf(si), new Date());
        // The next one first, in minutes; then the clock times. No times: how often, if known.
        const inMin = passes.length ? Math.max(0, Math.round((passes[0].getTime() - Date.now()) / 60000)) : undefined;
        const when = passes.length
          ? h("span", { class: "stop-when" }, h("b", null, t("inAbout", inMin!)), h("small", null, passes.map(clock).join(sep())))
          : h("small", { class: "muted" }, l.headway ? t("everyAbout", l.headway) : t("timesNotPublished"));
        return h(
          "li",
          null,
          h(
            "button",
            { class: "row", onclick: () => go({ name: "line", line: li, variant: vi }) },
            lineBadge(l.ref, l.colour),
            h("span", { class: "row-main" }, h("bdi", null, `${toArrow()} ${vTo(v)}`), when),
            icon.chevron(),
          ),
        );
      }),
    ),
    serving.some(({ li }) => net.lines[li].hours) ? h("p", { class: "fine stop-foot" }, t("passesNote")) : null,
    h("p", { class: "fine provenance" }, reportButton({ s: String(s.id) }, nm(s.n) || t("stop"))),
  );
}

export function endpointButtons(ep: Endpoint) {
  return h(
    "div",
    { class: "actions two" },
    h("button", { class: "btn", onclick: () => setEndpoint("from", ep) }, icon.origin(), t("fromHere")),
    h("button", { class: "btn btn-primary", onclick: () => setEndpoint("to", ep) }, icon.dest(), t("toHere")),
  );
}

export function pointBody(ll: LngLat) {
  const near = router.stopsNear(ll, 700);
  const seen = new Set<string>();
  const list = near.filter((x) => {
    const k = net.stops[x.stop].n.d ?? String(x.stop);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 3);
  return h(
    "div",
    { class: "point" },
    header(t("pointOnMap"), list[0] ? `${t("near")} ${nm(net.stops[list[0].stop].n)}` : null),
    endpointButtons({ ll, label: phrase("pointOnMap"), kind: "map" }),
    list.length
      ? h(
          "ul",
          { class: "list stop-near" },
          list.map((x) => h("li", null, h("button", { class: "row", onclick: () => go({ name: "stop", stop: x.stop }) }, h("span", { class: "row-icon" }, icon.stop()), h("span", { class: "row-main" }, h("span", null, nm(net.stops[x.stop].n))), h("span", { class: "walk-min" }, icon.walk(), fmtMinutes((x.crow * 1.3) / 1.25)), linesAt(x.stop, 3)))),
        )
      : null,
  );
}
