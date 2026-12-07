import { dist } from "../geo.ts";
import { fmtDistance, fmtMinutes, getLang, t, sep } from "../i18n.ts";
import { h, icon } from "../ui/dom.ts";
import { fmtDH } from "../fares.ts";
import { buildOptions, learnVot, nearTie, recommend, tradeoff, winners, type Option } from "../compare.ts";
import { getPrefs, savePrefs } from "../app/prefs.ts";
import { walkPace } from "../pace.ts";
import { net, nm, router, state } from "../app/state.ts";
import { go } from "../app/nav.ts";
import { recents, setEndpoint, startTime } from "../app/plan.ts";
import { clock, tripControls } from "./tripopts.ts";
import { departFor, shownDepart, shownUpTo } from "../depart.ts";
import { cardDue, dataNote, legChips, linesAt, mustCross, previewTrip, stopLine } from "./common.ts";

export function resultsBody() {
  const to = state.to;
  const nearest = to ? router.stopsNear(to.ll, 900).slice(0, 40) : [];
  // One row per stop name: the closest platform.
  const seen = new Set<string>();
  const near = nearest.filter((x) => {
    const k = net.stops[x.stop].n.d ?? String(x.stop);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 4);
  const nearBlock = near.length
    ? h(
        "div",
        { class: "section" },
        h("h3", { class: "section-title label" }, t("stopsNearDest")),
        h(
          "ul",
          { class: "list stop-near" },
          near.map((x) =>
            h(
              "li",
              null,
              h(
                "button",
                { class: "row", onclick: () => go({ name: "stop", stop: x.stop }) },
                h("span", { class: "row-icon" }, icon.stop()),
                h("span", { class: "row-main" }, h("span", null, nm(net.stops[x.stop].n)), stopLine(x.stop)),
                h("span", { class: "walk-min" }, icon.walk(), fmtMinutes((x.crow * 1.3) / 1.25)),
                linesAt(x.stop, 3),
              ),
            ),
          ),
        ),
      )
    : null;
  if (state.from && to && dist(state.from.ll, to.ll) < 80)
    return h(
      "div",
      { class: "empty-state" },
      h("span", { class: "row-icon" }, icon.pin()),
      h("p", null, t("samePlace")),
      h("div", { class: "tip-actions" }, h("button", { class: "btn btn-small btn-primary", onclick: () => go({ name: "search", field: "to" }) }, t("changeDest"))),
      // Somewhere you went before is one tap away.
      ...(() => {
        const rec = recents().filter((ep) => dist(ep.ll, to.ll) >= 80).slice(0, 3);
        return rec.length
          ? [
              h("h3", { class: "section-title label" }, t("recent")),
              h("ul", { class: "list" }, rec.map((ep) => h("li", null, h("button", { class: "row", onclick: () => setEndpoint("to", ep) }, h("span", { class: "row-icon" }, icon.clock()), h("span", { class: "row-main" }, h("span", null, nm(ep.label)), ep.sub ? h("small", { class: "muted" }, nm(ep.sub)) : null), icon.chevron())))),
            ]
          : [];
      })(),
    );
  if (!state.journeys.length)
    return h(
      "div",
      null,
      tripControls(),
      h(
        "div",
        { class: "empty-state" },
        h("span", { class: "row-icon" }, icon.bus()),
        h("p", null, t("noTrip")),
        h("div", { class: "tip-actions" }, h("button", { class: "btn btn-small btn-primary", onclick: () => go({ name: "search", field: "from" }) }, t("changeStart")), h("button", { class: "btn btn-small", onclick: () => go({ name: "lines" }) }, t("seeLines"))),
      ),
      nearBlock,
      dataNote(),
    );
  // No bus within the usual walk: say how far the first stop is, before the options.
  const firstWalk = state.journeys.find((j) => j.rides > 0)?.legs[0];
  const longWalk = state.widened && firstWalk?.kind === "walk" ? h("p", { class: "tip tip-walk" }, icon.walk(), h("small", null, t("longWalk", fmtMinutes(firstWalk.seconds)))) : null;
  return h("div", { class: "results" }, tripControls(), compareBlock(longWalk), nearBlock, dataNote());
}

// ---------- comparing every way to get there ----------
// Options are ranked by generalised cost: price plus time, priced at the
// rider's own value of time (the slider), walking and waiting weighted heavier.
export function compareBlock(extraNote: Node | null = null) {
  if (!state.from || !state.to) return null;
  // Arrive by: the night note and the clock work from when the trip would leave, about an hour before.
  const w = state.when;
  const at = w.mode === "arrive" ? new Date(w.at - 3600_000) : startTime();
  const { options, note, night, evening } = buildOptions(net, state.journeys, state.from.ll, state.to.ll, at, walkPace());
  // What a maps app shows on each trip: leave – arrive, when the bus comes and from where, the walk to it.
  const cardTimes = (o: Option): CardTimes => {
    const j = o.journey !== undefined ? state.journeys[o.journey] : undefined;
    const d = j ? departFor(net, j, startTime()) : undefined;
    if (j && d) shownDepart.set(j, d);
    // From the clock minutes shown (10:05 → 10:43 is 38 min), so a duration and a "+7 min" always match the times on screen.
    const clockMin = (x: Date) => Math.floor(x.getTime() / 60000);
    const minutes = Math.max(1, d ? clockMin(d.arrive) - clockMin(d.leave) : Math.round(o.seconds / 60));
    const line = d?.line !== undefined ? net.lines[d.line] : undefined;
    // Both directions often share a name: say when this one is across the road from the start.
    const first = j?.legs[0];
    const cross = d?.stop !== undefined && first?.kind === "walk" && mustCross(first.from, d.stop, first.metres);
    void cross; // the Trip walk row and the close-up say which side of the road
    const stopName = d?.stop !== undefined ? `\u2068${nm(net.stops[d.stop].n)}\u2069` : "";
    const lineName = line ? (line.brt ? t("brt") : `${t("lineWord")} ${line.ref}`) : "";
    const catchLine = !line ? null : d!.catchAt && w.mode !== "arrive" ? t("catchAt", lineName, clock(d!.catchAt), stopName) : stopName;
    const walk = d && d.walkSeconds > 30 ? `${fmtMinutes(d.walkSeconds)} ${t("walkMin")}` : null;
    const every = d?.everyMinutes ? (line?.headway ? t("everyN", d.everyMinutes) : t("everyAbout", d.everyMinutes)) : null;
    let times: string;
    if (w.mode === "arrive") {
      const leave = new Date(w.at - o.range[1] * 1000);
      times = leave.getTime() < Date.now() ? t("tooLate") : t("leaveBefore", clock(leave));
    } else {
      // Clock times are estimates: they say "about". Leaving now, only the arrival is worth a clock.
      const leave = d?.leave ?? startTime();
      const arrive = clock(d?.arrive ?? new Date(leave.getTime() + o.seconds * 1000));
      // The time chip above already says when you leave; the card says when you'd get there.
      times = t("arriveAbout", arrive);
    }
    void walk;
    return { times, minutes, catchLine, walkLine: every };
  };
  const prefs = getPrefs();
  // Every trip is shown, best first (as in a maps app): a slower trip from another stop nearby is
  // still a choice the rider may want, so none is hidden behind a link.
  const win = winners(options, (o) => cardTimes(o).minutes);
  const list = h("div", { class: "options" });
  // A long walk to the first stop is told under the first trip. Late at night the warning comes first:
  // it changes what every trip below can promise.
  const notes = [extraNote].filter(Boolean) as Node[];
  const nightWarning = night ? h("p", { class: "tip tip-night", role: "note" }, icon.clock(), h("span", null, t("nightNote"))) : null;
  // From the evening on, a bus whose line publishes no hours may well not come.
  const unsure = (o: Option) => {
    if (!evening || o.journey === undefined) return false;
    return state.journeys[o.journey].legs.some((l) => l.kind === "ride" && !net.lines[l.line].hours);
  };
  const draw = (preview = true) => {
    const ranked = recommend(options, prefs);
    const longest = Math.max(...ranked.map((o) => o.range[1]), 1);
    list.replaceChildren(
      ...ranked.flatMap((o, i) => [
        optionRow(
          o,
          i === 0,
          // The top option needs no label (it's first); the others say what they're best at.
          [...(unsure(o) ? [t("nightUnsure")] : []), ...(i === 0 ? [] : [nearTie(ranked[0], o, prefs) && t("nearTie"), win.fast === o && t("prioFast"), win.cheap === o && t("prioCheap"), win.walk === o && t("prioWalk")])].filter(Boolean) as string[],
          longest,
          i === 0 ? null : tradeText(ranked[0], o),
          i === 0 ? 0 : cardTimes(o).minutes - cardTimes(ranked[0]).minutes,
          cardTimes(o),
          () => {
            // Picking something other than the top option teaches the app a little.
            const next = { ...prefs, vot: learnVot(o, options, prefs) };
            savePrefs(next);
          },
        ),
        ...(i === 0 ? notes : []),
      ]),
    );
    const top = ranked[0];
    if (preview && top?.journey !== undefined) previewTrip(top.journey);
  };
  draw();
  // "Leave now" times move with the clock: refresh them every minute while the list is on screen.
  if (w.mode === "now") {
    const tick = window.setInterval(() => (list.isConnected ? draw(false) : window.clearInterval(tick)), 60_000);
  }
  return h(
    "div",
    { class: "compare" },
    nightWarning,
    list,
    note ? h("p", { class: "tip" }, h("span", { class: "row-main" }, h("strong", null, t("petitTaxi")), h("small", null, t("petitTaxiOtherTown", note.town)))) : null,
  );
}

/** "2.5 DH less · 10 min more" compared with the recommended option. */
export function tradeText(best: Option, o: Option) {
  const { dMin, dDH } = tradeoff(best, o);
  const bits: string[] = [];
  if (dDH !== undefined && dDH !== 0) bits.push(dDH < 0 ? t("tradeCheaper", fmtNum(-dDH)) : t("tradeDearer", fmtNum(dDH)));
  void dMin; // the minutes go next to the duration ("+8 min")
  return bits.length ? bits.join(sep()) : null;
}
export const fmtNum = (n: number) => (n % 1 ? n.toFixed(1).replace(".", getLang() === "en" ? "." : ",") : String(n));



export interface CardTimes {
  times: string; // "10:14 – 10:58", or "Partez avant 07:05"
  minutes: number;
  catchLine: string | null; // "Trambus à 10:19 de Rue de la Foire"
  walkLine: string | null; // "5 min à pied · toutes les 10 min"
}

// A trip, the way a maps app lists it: times and duration, the lines, when and where to get on, the walk.
/** "+8 min": the sign stays with its number in Arabic too (an isolated "+8", then the unit). */
function signedMinutes(dMin: number) {
  const [num, ...unit] = fmtMinutes(Math.abs(dMin) * 60).split(/[ \u00a0]/);
  return [h("bdi", { dir: "ltr" }, `${dMin > 0 ? "+" : "−"}${num}`), `\u00a0${unit.join(" ")}`];
}
export function optionRow(o: Option, first: boolean, tags: string[], _longest: number, trade: string | null, dMin: number, when: CardTimes, onChoose: () => void) {
  const j = o.journey !== undefined ? state.journeys[o.journey] : undefined;
  let head: Node;
  if (o.kind === "transit" && j) head = legChips(j);
  else if (o.kind === "walk") head = h("span", { class: "mode-name" }, icon.walk(), `${t("walkAll")} · ${fmtDistance(o.walkMetres)}`);
  else head = h("span", { class: "mode-name" }, icon.car(), o.kind === "airportTaxi" ? `${t("airportTaxi")} · ${t("airportTaxiSub")}` : t("petitTaxi"));
  const price = !o.cost
    ? t("fareUnknown")
    : o.cost.high === 0
      ? t("free")
      : o.cost.low === o.cost.high
        ? // A bus or Trambus fare is published: no "about". A taxi's is an estimate.
          `${o.kind === "transit" || o.kind === "walk" ? "" : "≈ "}${fmtDH(o.cost.low)}${o.perCar ? ` ${t("perCar")}` : ""}`
        : `≈ ⁦${o.cost.low}–${o.cost.high} DH⁩`;
  const hi = Math.max(1, Math.round(o.range[1] / 60));
  if (j) shownUpTo.set(j, hi);
  const range = hi > when.minutes + 1 ? t("upTo", `\u2066${hi}\u2069 ${t("min")}`) : null;
  const card = cardDue(j);
  const body = [
    tags.length ? h("div", { class: "opt-tags" }, tags.map((x) => h("span", { class: `opt-tag${x === t("nightUnsure") ? " opt-tag-warn" : ""}` }, x))) : null,
    // 1: the duration is the card's headline; at the end, when you'd get there.
    h(
      "div",
      { class: "opt-row opt-head" },
      h("span", { class: "opt-dur-wrap" }, h("span", { class: "opt-dur" }, fmtMinutes(when.minutes * 60)), Math.abs(dMin) >= 1 ? h("span", { class: "opt-delta" }, signedMinutes(dMin)) : null),
      h("span", { class: "opt-clock" }, when.times),
    ),
    // 2: the legs, with a unit on every walk; at the end, the fare.
    h("div", { class: "opt-row" }, head, h("span", { class: "ticket-fare" }, price, card ? h("span", { class: "fare-card" }, t("cardPlus", fmtDH(card))) : null)),
    // 3: where to get on, and which side of the road.
    when.catchLine ? h("p", { class: "opt-catch" }, icon.stop(), h("span", null, when.catchLine)) : null,
    // 4: how often it comes and how long it can take; on the others, what this one costs you.
    when.walkLine || range || trade
      ? h(
          "div",
          { class: "opt-row opt-meta" },
          h("span", null, when.walkLine || range ? icon.repeat() : null, [when.walkLine, range].filter(Boolean).join(sep())),
          trade ? h("span", { class: "opt-trade" }, trade) : null,
        )
      : null,
  ];
  if (o.journey === undefined) return h("div", { class: `option${first ? " best" : ""}` }, body);
  const ji = o.journey;
  return h(
    "button",
    {
      class: `option${first ? " best" : ""}`,
      "data-j": ji,
      onmouseenter: () => previewTrip(ji),
      onfocus: () => previewTrip(ji),
      onclick: () => {
        onChoose();
        go({ name: "trip", index: ji });
      },
    },
    body,
  );
}
