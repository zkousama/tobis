import { waitFor, type Journey, type RideLeg } from "../router.ts";
import { bearing, type LngLat } from "../geo.ts";
import { fmtDistance, fmtMinutes, fmtStops, getLang, t } from "../i18n.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { visible } from "../ui/colour.ts";
import { fareFor, fmtDH, hasCard } from "../fares.ts";
import { bmap, net, nm, render, state, vTo } from "../app/state.ts";
import { go } from "../app/nav.ts";
import { rideRefs, startTime, tripHash } from "../app/plan.ts";
import { clock } from "./tripopts.ts";
import { departFor } from "../depart.ts";
import { cardNote, header, journeyFare, legChips, lineNotices, mustCross, stopLine, variantOf } from "./common.ts";

export const DIRS = {
  fr: ["le nord", "le nord-est", "l'est", "le sud-est", "le sud", "le sud-ouest", "l'ouest", "le nord-ouest"],
  ar: ["الشمال", "الشمال الشرقي", "الشرق", "الجنوب الشرقي", "الجنوب", "الجنوب الغربي", "الغرب", "الشمال الغربي"],
  en: ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"],
};
export function heading(a: LngLat, b: LngLat) {
  const i = Math.round(bearing(a, b) / 45) % 8;
  const lang = getLang();
  return lang === "fr" ? `vers ${DIRS.fr[i]}` : lang === "ar" ? `جهة ${DIRS.ar[i]}` : `head ${DIRS.en[i]}`;
}

// A trip as a vertical route: dotted line for walking, the line's colour for
// riding, a dot at each place you change what you're doing.
// Leave – arrive, as on the trip's card; for "arrive by", by when.
function tripSpan(j: Journey) {
  const w = state.when;
  if (w.mode === "arrive") return { minutes: Math.round(j.seconds / 60), text: t("whenSummaryArrive", clock(new Date(w.at))) };
  const d = departFor(net, j, startTime());
  return { minutes: Math.max(1, Math.round((d.arrive.getTime() - d.leave.getTime()) / 60000)), text: `${clock(d.leave)} – ${clock(d.arrive)}` };
}

/** WhatsApp with a message ready: where the trip goes, and a link that opens the same trip in Tobis. */
function whatsappUrl(j: Journey) {
  const link = `${location.origin}${location.pathname}${tripHash(state.from!, state.to!, rideRefs(j))}`;
  const to = nm(state.to?.label);
  const text = state.from?.kind === "me" ? t("shareTripTo", to) : t("shareTrip", nm(state.from?.label), to);
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${link}`)}`;
}

// A stop's name zooms the map onto it, as tapping a step does in a maps app: close enough to see
// which side of the road it's on.
const stopName = (stop: number) =>
  h("button", { class: "tl-stop-name", onclick: () => bmap?.flyTo(net.stops[stop].ll, 17.5) }, nm(net.stops[stop].n));

export function tripBody(index: number) {
  const j = state.journeys[index];
  const steps: Node[] = [];
  const dot = (cls = "") => h("span", { class: `tl-mark ${cls}` });
  const note = (ic: HTMLElement, text: string) => h("p", { class: "tl-note" }, ic, h("span", null, text));
  steps.push(h("li", { class: "tl tl-place" }, h("span", { class: "tl-mark tl-start" }, icon.origin()), h("div", { class: "tl-main" }, h("strong", null, nm(state.from?.label)))));
  j.legs.forEach((leg, i) => {
    if (leg.kind === "walk") {
      const toDest = i === j.legs.length - 1;
      const next = j.legs[i + 1] as RideLeg | undefined;
      const boardAt = toDest ? undefined : variantOf(next!).stops[next!.board];
      const target = boardAt === undefined ? nm(state.to?.label) : nm(net.stops[boardAt].n);
      const cross = boardAt !== undefined && mustCross(leg.from, boardAt, leg.metres);
      steps.push(
        h(
          "li",
          { class: "tl tl-walk" },
          h("span", { class: "tl-mark tl-walk-icon" }, icon.walk()),
          h("div", { class: "tl-main" }, h("span", null, `${toDest ? t("stepArrive") : cross ? t("stepCrossTo") : t("stepWalkTo")} ${target}`), h("small", { class: "muted" }, `${fmtMinutes(leg.seconds)} · ${fmtDistance(leg.metres)} · ${heading(leg.from, leg.to)}`)),
        ),
      );
      return;
    }
    const line = net.lines[leg.line];
    const v = variantOf(leg);
    const c = `--c:${visible(line.colour)}`;
    const boardStop = v.stops[leg.board];
    const rideIdx = j.legs.filter((l) => l.kind === "ride");
    const firstRide = rideIdx[0] === leg;
    const lastRide = rideIdx.at(-1) === leg;
    const alightStop = v.stops[leg.alight];
    const between = v.stops.slice(leg.board + 1, leg.alight);
    const before = leg.alight - 1 > leg.board ? v.stops[leg.alight - 1] : undefined;
    const fare = fareFor(line, v, leg.board, leg.alight);
    const list = h("ol", { class: "mini-stops", hidden: true }, between.map((s) => h("li", null, nm(net.stops[s].n))));
    const toggle = between.length
      ? h(
          "button",
          {
            class: "link",
            onclick: () => {
              list.hidden = !list.hidden;
              toggle!.textContent = list.hidden ? t("showStops") : t("hideStops");
            },
          },
          t("showStops"),
        )
      : null;
    // The first bus, when its line publishes times: when it should come, and when to set off to catch it.
    const dep = firstRide && state.when.mode !== "arrive" ? departFor(net, j, startTime()) : undefined;
    const waitNote = dep?.catchAt
      ? t("catchNote", clock(dep.catchAt), clock(dep.leave))
      : line.taxi
        ? t("taxiLeaves")
        : line.headway
          ? t("noteWait", line.headway)
          : t("noteWaitUnknown", fmtMinutes(waitFor(line)));
    steps.push(
      h(
        "li",
        { class: "tl tl-stop", style: c },
        dot(),
        h(
          "div",
          { class: "tl-main" },
          stopName(boardStop),
          stopLine(boardStop),
          firstRide ? h("button", { class: "link tl-other", onclick: () => go({ name: "pickStop", which: "board" }) }, t("otherStop")) : null,
          h("div", { class: "tl-board" }, `${line.taxi ? t("takeTaxi") : t("stepTake")} `, lineBadge(line.ref, line.colour), ` ${t("towards")} `, h("strong", null, vTo(v))),
          note(icon.clock(), waitNote),
          lineNotices(line, true),
        ),
      ),
      h(
        "li",
        { class: "tl tl-ride", style: c },
        h("span", { class: "tl-mark" }),
        h(
          "div",
          { class: "tl-main" },
          h("span", null, `${fmtStops(leg.alight - leg.board)} · ${fmtMinutes(leg.seconds)}`),
          fare ? h("small", { class: "muted" }, `${t("fare")} ${line.taxi ? "≈ " : ""}${fmtDH(fare.normal)}${line.taxi ? ` ${t("perSeat")}` : ""}${fare.card && fare.card !== fare.normal ? `, ${fmtDH(fare.card)} ${t("withCard")}` : ""}`) : null,
          fare?.firstCard && !hasCard(line.ref) ? cardNote(line.ref, fare.firstCard, fare.normal, render) : null,
          toggle,
          list,
        ),
      ),
      h(
        "li",
        { class: "tl tl-stop tl-off", style: c },
        dot(),
        h(
          "div",
          { class: "tl-main" },
          h("small", { class: "tl-off-label" }, t("stepGetOff")),
          stopName(alightStop),
          stopLine(alightStop),
          lastRide ? h("button", { class: "link tl-other", onclick: () => go({ name: "pickStop", which: "alight" }) }, t("otherStop")) : null,
          before !== undefined ? note(icon.bell(), t("noteGetReady", nm(net.stops[before].n))) : null,
        ),
      ),
    );
  });
  steps.push(h("li", { class: "tl tl-place" }, h("span", { class: "tl-mark tl-end" }, icon.dest()), h("div", { class: "tl-main" }, h("strong", null, nm(state.to?.label)))));
  const fare = journeyFare(j);
  return h(
    "div",
    { class: "trip" },
    header(h("span", { class: "head-legs" }, legChips(j)), null),
    h(
      "div",
      { class: "trip-summary" },
      // The same times as the trip's card: leave – arrive, the walk timed to the first bus where its line has times.
      h("span", { class: "journey-time" }, fmtMinutes(tripSpan(j).minutes * 60)),
      h("span", { class: "muted" }, `${tripSpan(j).text} · ${fmtDistance(j.walkMetres)} ${t("walkMin")}${fare ? ` · ${fmtDH(fare)}` : ""}`),
    ),
    // Start sits under the summary, as in a maps app: seen at once, and never floating over the steps.
    h(
      "div",
      { class: "trip-start" },
      h("button", { class: "btn btn-primary", onclick: () => go({ name: "ride", index }) }, icon.arrow(), t("startTrip")),
      h("a", { class: "share-wa", href: whatsappUrl(j), target: "_blank", rel: "noopener" }, icon.whatsapp(), h("span", null, t("shareWhatsApp"))),
    ),
    h("ol", { class: "timeline" }, steps),
    h("p", { class: "fine" }, t("estimates")),
  );
}
