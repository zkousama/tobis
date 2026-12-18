import type { LngLat } from "../geo.ts";
import { fmtDistance, fmtMinutes, fmtStops, t, sep } from "../i18n.ts";
import { visible } from "../ui/colour.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { fmtDH } from "../fares.ts";
import { net, nm, phrase, render, router, state, type Endpoint, vEnds, vTo, towardTo } from "../app/state.ts";
import { go } from "../app/nav.ts";
import { catchBusHere, plan, setEndpoint } from "../app/plan.ts";
import { clock } from "./tripopts.ts";
import { dayKey } from "../timetable.ts";
import type { Line, Timetable } from "../network.ts";
import { departuresAt, endsEl, header, lineNotices, linesAt, provenanceLine, reportButton, stopLine } from "./common.ts";

export function linesBody() {
  // One row per line: a fixed badge column, so every name starts at the same place.
  const rows = net.lines.map((l, li) => {
    const v = l.variants[0];
    const routable = l.variants.some((x) => x.stops.length >= 2);
    const fare = l.fare?.kind === "flat" ? fmtDH(l.fare.normal) : undefined;
    const title = endsEl(v, l.brt ? t("brt") : undefined);
    // How often (the figure the stop page gives), then the fare when it's published.
    const often = !l.taxi && l.headway ? t("everyN", l.headway) : null;
    const meta = [often, fare ?? t("fareUnknown")].filter(Boolean).join(sep());
    // What a search matches: the number, the ends, and every stop's name.
    const words = [l.ref, l.brt ? t("brt") : "", ...l.variants.flatMap((x) => [vEnds(x), ...x.stops.map((s) => nm(net.stops[s].n))])].join(" ").toLowerCase();
    const li_ = h(
      "li",
      null,
      h(
        "button",
        { class: "row line-row", onclick: () => go({ name: "line", line: li, variant: 0 }) },
        h("span", { class: "badge-col" }, l.brt ? h("span", { class: "badge brt-tile", style: `--c:${l.colour}` }, icon.tram()) : lineBadge(l.ref, l.colour)),
        h("span", { class: "row-main" }, title, !routable ? h("small", { class: "muted" }, t("pathOnly")) : h("small", { class: "muted" }, meta)),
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
              towardTo(vTo(x)),
            ),
          ),
        )
      : null;
  // Two short lines: the line itself, then what it costs.
  // Stops and length on one line, how often on its own: no separator left hanging at a line's end.
  const shape = [fmtStops(v.stops.length), fmtDistance(v.length)];
  const often = l.headway ? t("noteWait", l.headway) : null;
  const cost = [l.fare?.kind === "flat" ? fmtDH(l.fare.normal) : null, l.fare?.kind === "flat" && l.fare.firstCard ? t("cardLine", fmtDH(l.fare.firstCard + l.fare.normal)) : null].filter((x): x is string => !!x);
  // Each fact holds together; a line breaks only between facts.
  // Each fact whole; the separator is drawn after it (CSS), so a fact's own comma never splits it.
  const factRow = (cls: string, xs: string[]) => h("span", { class: `${cls} fact-row` }, ...xs.map((x) => h("span", { class: "fact" }, x)));
  const facts = h("span", { class: "facts" }, factRow("facts-shape", shape), often ? factRow("facts-often", [often]) : null, cost.length ? factRow("facts-cost", cost) : null);
  return h(
    "div",
    { class: "line" },
    // Badge, then what it is ("Trambus", "Line 3") over where it goes.
    header(h("span", { class: "head-line" }, lineBadge(l.ref, l.colour, "lg"), h("span", { class: "head-line-text" }, h("small", { class: "eyebrow" }, l.brt ? t("brt") : `${t("lineWord")} ${l.ref}`), endsEl(v))), facts),
    dirs,
    timetableEl(l, vi),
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
              h("button", { class: "row", onclick: () => go({ name: "stop", stop: s }) }, h("span", { class: "row-main" }, h("span", null, nm(net.stops[s].n)), i > 0 && net.stops[v.stops[i - 1]].area === net.stops[s].area ? null : stopLine(s, false)), icon.chevron()),
            ),
          ),
        ),
    provenanceLine(l),
  );
}

// The published departures from this direction's first stop, today's list first; past ones fade.
function timetableEl(l: Line, vi: number) {
  const tt = l.timetable?.[vi];
  if (!tt) return null;
  const now = new Date();
  const today = dayKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const mins = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  let day: keyof Timetable = today;
  const box = h("section", { class: "timetable" });
  const draw = () => {
    const times = tt[day];
    const next = day === today ? times.findIndex((x) => mins(x) >= nowMin) : -1;
    const days = (["mf", "sat", "sun"] as const).map((d) =>
      h("button", { class: d === day ? "on" : "", role: "tab", "aria-selected": d === day ? "true" : "false", onclick: () => ((day = d), draw()) }, t(`day_${d}`)),
    );
    box.replaceChildren(
      h("h3", { class: "section-title label" }, t("departuresFrom", nm(net.stops[l.variants[vi].stops[0]].n))),
      h("div", { class: "segmented", role: "tablist" }, days),
      h(
        "ol",
        { class: "tt-times" },
        times.map((x, i) => h("li", { class: day !== today ? "" : i === next ? "next" : next < 0 || i < next ? "past" : "" }, x)),
      ),
    );
  };
  draw();
  return box;
}

export function stopBody(si: number) {
  const s = net.stops[si];
  // Only directions you can board here, in the same order as Home's departures: soonest, then most frequent.
  const serving = departuresAt(si);
  return h(
    "div",
    { class: "stop" },
    header(nm(s.n) || t("stop"), stopLine(si)),
    h("h3", { class: "section-title label" }, t("linesHere")),
    h(
      "ul",
      { class: "list" },
      serving.map(({ li, vi, inMin, passes, every }) => {
        const l = net.lines[li];
        const v = l.variants[vi];
        // Like a maps app's stop card: the next pass in minutes, then the clock times, where the line has
        // estimated times; else how often it's thought to come.
        // One form for every row: where it goes, then the figure in bold, then the published times if any.
        const figure = passes.length ? t("inAbout", inMin!) : l.headway ? t("everyN", every) : null;
        const when = h(
          "span",
          { class: "stop-when" },
          figure ? h("b", null, figure) : null,
          passes.length ? h("small", null, passes.map(clock).join(sep())) : null,
        );
        return h(
          "li",
          null,
          h(
            "button",
            { class: "row", onclick: () => go({ name: "line", line: li, variant: vi }) },
            h("span", { class: "badge-col" }, l.brt ? h("span", { class: "badge brt-tile", style: `--c:${l.colour}` }, icon.tram()) : lineBadge(l.ref, l.colour)),
            h("span", { class: "row-main stop-row" }, towardTo(vTo(v)), when),
            icon.chevron(),
          ),
        );
      }),
    ),
    // Departures first, as a transit app's stop card; then what you can do from here.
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
    h("p", { class: "fine provenance" }, reportButton({ s: String(s.id) }, nm(s.n) || t("stop"))),
  );
}

export function endpointButtons(ep: Endpoint) {
  return h(
    "div",
    { class: "actions two" },
    h("button", { class: "btn", onclick: () => setEndpoint("from", ep) }, icon.origin(), t("fromHere")),
    h("button", { class: "btn", onclick: () => setEndpoint("to", ep) }, icon.dest(), t("toHere")),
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
