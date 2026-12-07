import { waitFor, type Journey, type RideLeg } from "../router.ts";
import { bearing, dist, projectNear, sliceLine, type LngLat } from "../geo.ts";
import { fmtDistance, fmtMinutes, fmtStops, getLang, t, sep } from "../i18n.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { visible } from "../ui/colour.ts";
import { fareFor, fmtDH, hasCard } from "../fares.ts";
import { bmap, net, nm, render, state, vTo, toward } from "../app/state.ts";
import { go, setSheet } from "../app/nav.ts";
import { rideRefs, startTime, tripHash } from "../app/plan.ts";
import { clock } from "./tripopts.ts";
import { departFor, shownDepart, shownUpTo } from "../depart.ts";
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
  const d = shownDepart.get(j) ?? departFor(net, j, startTime());
  const minutes = Math.max(1, Math.round((d.arrive.getTime() - d.leave.getTime()) / 60000));
  return { minutes, text: t("arriveAbout", clock(d.arrive)) };
}

/** WhatsApp with a message ready: where the trip goes, and a link that opens the same trip in Tobis. */
function whatsappUrl(j: Journey) {
  const link = `${location.origin}${location.pathname}${tripHash(state.from!, state.to!, rideRefs(j))}`;
  const to = nm(state.to?.label);
  const text = state.from?.kind === "me" ? t("shareTripTo", to) : t("shareTrip", nm(state.from?.label), to);
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${link}`)}`;
}

// A stop's name zooms the map onto it, as tapping a step does in a maps app. Where the bus gets on, the
// map goes down into the street instead: the stop on its side, the other direction's across the road.
const stopName = (stop: number, board?: RideLeg) =>
  h("button", { class: "tl-stop-name", onclick: () => (board ? showStop(stop, board) : bmap?.flyTo(net.stops[stop].ll, 17.5)) }, nm(net.stops[stop].n));

/**
 * The line's last ~90 m before the stop where you get on: the bus in the close-up drives it. The route
 * runs down the middle of the road and the stop is on the kerb, so over the last 35 m the bus eases
 * across to the kerb, as it does when it pulls in.
 */
function lead(leg: RideLeg) {
  const v = variantOf(leg);
  const along = v.along[leg.board];
  if (along === undefined) return undefined;
  // Where the stop meets its line, the same point the trip's coloured line starts from.
  const at = projectNear(v.shape, net.stops[v.stops[leg.board]].ll, along).along;
  if (at < 30) return undefined;
  const raw = sliceLine(v.shape, Math.max(0, at - 90), at);
  if (raw.length < 2) return undefined;
  const pts: LngLat[] = [raw[0]]; // every ~4 m, so the pull-in is a curve and not one sideways step
  for (let i = 1; i < raw.length; i++) {
    const n = Math.max(1, Math.round(dist(raw[i - 1], raw[i]) / 4));
    for (let k = 1; k <= n; k++) pts.push([raw[i - 1][0] + ((raw[i][0] - raw[i - 1][0]) * k) / n, raw[i - 1][1] + ((raw[i][1] - raw[i - 1][1]) * k) / n]);
  }
  const end = pts.at(-1)!, kerb = net.stops[v.stops[leg.board]].ll;
  if (dist(end, kerb) > 30) return pts; // the stop is far off the drawn route: don't swerve to it
  const off = [kerb[0] - end[0], kerb[1] - end[1]];
  let left = 0; // metres to the end
  for (let i = pts.length - 1; i >= 0; i--) {
    if (i < pts.length - 1) left += dist(pts[i], pts[i + 1]);
    const w = Math.max(0, 1 - left / 35);
    const ease = w * w * (3 - 2 * w);
    pts[i] = [pts[i][0] + off[0] * ease, pts[i][1] + off[1] * ease];
  }
  return pts;
}

function showStop(stop: number, leg: RideLeg) {
  const s = net.stops[stop];
  const hd = s.hd;
  if (hd === undefined || !bmap) return bmap?.flyTo(s.ll, 17.5);
  const line = net.lines[leg.line];
  const twin = s.tw !== undefined ? net.stops[s.tw] : undefined;
  const from = state.from && dist(state.from.ll, s.ll) < 250 ? state.from : undefined;
  // Every place the sheet names is in the picture (one beside the start hangs below its spot).
  const places = [s.near, twin?.near]
    .filter((p): p is number => p !== undefined)
    .filter((p, i, a) => a.indexOf(p) === i)
    .map((p) => net.places[p])
    .filter((p) => dist(p.ll, s.ll) < 120);
  // The stop across the road, with where its buses go: it tells you which bus not to wait for.
  const away = twin ? line.variants.find((x) => x !== variantOf(leg) && x.stops.includes(s.tw!)) : undefined;
  // The panel steps aside so the street has the screen, with Start trip in a bar; back when it ends.
  setSheet("peek");
  const map = bmap;
  setTimeout(() => void map.closeUp({
    ll: s.ll,
    hd,
    text: t("waitHere"),
    back: t("backToTrip"),
    badge: line.brt ? "Trambus" : line.ref,
    colour: line.colour,
    twin: twin ? { ll: twin.ll, text: t("otherDirection"), badge: away ? (line.brt ? "Trambus" : line.ref) : undefined } : undefined,
    twinTo: away ? toward(vTo(away)) : undefined,
    to: toward(vTo(variantOf(leg))),
    go: { text: t("startTrip"), icon: icon.arrow(), onclick: () => go({ name: "ride", index: state.journeys.findIndex((x) => x.legs.includes(leg)) }) },
    landmarks: places.map((p) => ({ ll: p.ll, text: nm(p.n), below: !!from && dist(p.ll, from.ll) < 60 })),
    path: lead(leg),
    // Where you set off from, when it's in the picture: so "cross the road" is something you can see.
    start: from ? { ll: from.ll, text: from.kind === "me" ? t("myLocation") : nm(from.label) } : undefined,
    onBack: () => setSheet("half"),
  }), 280);
}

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
      const cross = boardAt !== undefined && mustCross(leg.from, boardAt, leg.metres);
      steps.push(
        h(
          "li",
          { class: "tl tl-walk" },
          h("span", { class: "tl-mark tl-walk-icon" }, icon.walk()),
          // The verb alone: the next row names the stop (or the destination) in big type.
          h("div", { class: "tl-main" }, h("span", { class: "tl-verb" }, toDest ? t("rideWalkDest") : cross ? t("rideCross") : t("rideWalkStop")), h("small", { class: "muted" }, [fmtMinutes(leg.seconds), fmtDistance(leg.metres), heading(leg.from, leg.to)].join(sep()))),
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
          : // The frequency first, as Ride says it, then what it means for the wait.
            // 2 short lines in every language: no separator left at a line's end, one height for every language.
            [t("everyAbout", Math.max(1, Math.round((waitFor(line) * 2) / 60))), t("avgWait", fmtMinutes(waitFor(line)))].map((x) => x.replace(/ /g, "\u00a0")).join("\n");
    steps.push(
      h(
        "li",
        { class: "tl tl-stop", style: c },
        dot(),
        h(
          "div",
          { class: "tl-main" },
          stopName(boardStop, leg),
          // The bus to take here and where it goes: the same "[3] → Vallée des Oiseaux" as on Ride.
          h("div", { class: "tl-board" }, lineBadge(line.ref, line.colour, "sm"), h("span", null, toward(vTo(v)))),
          stopLine(boardStop),
          note(icon.clock(), waitNote),
          firstRide ? h("button", { class: "link tl-other", onclick: () => go({ name: "pickStop", which: "board" }) }, t("otherStop")) : null,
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
  const firstLeg = j.legs.find((l): l is RideLeg => l.kind === "ride");
  const firstBoard = firstLeg ? { stop: variantOf(firstLeg).stops[firstLeg.board], leg: firstLeg } : undefined;
  return h(
    "div",
    { class: "trip" },
    header(h("span", { class: "head-legs" }, legChips(j)), null),
    h(
      "div",
      { class: "trip-summary" },
      // The same times as the trip's card: leave – arrive, the walk timed to the first bus where its line has times.
      h(
        "div",
        { class: "trip-sum-main" },
        h("span", { class: "journey-time" }, fmtMinutes(tripSpan(j).minutes * 60)),
        h("span", { class: "trip-sum-when" }, tripSpan(j).text),
        // The same "up to" as the trip's card: the duration is an estimate, and this is how long it can take.
        h(
          "span",
          { class: "trip-sum-meta" },
          [(shownUpTo.get(j) ?? 0) > tripSpan(j).minutes + 1 ? t("upTo", `\u2066${shownUpTo.get(j)}\u2069 ${t("min")}`) : null, `${fmtDistance(j.walkMetres)} ${t("walkMin")}`, fare ? fmtDH(fare) : null].filter(Boolean).join(sep()),
        ),
      ),
      h("a", { class: "icon-btn share-wa", href: whatsappUrl(j), target: "_blank", rel: "noopener", "aria-label": t("shareWhatsApp") }, icon.whatsapp()),
    ),
    // Start sits under the summary, as in a maps app: seen at once, and never floating over the steps.
    // Under it, the street view of where to wait, for the stop the first bus leaves from.
    h(
      "div",
      { class: "trip-start" },
      h("button", { class: "btn btn-primary", onclick: () => go({ name: "ride", index }) }, icon.arrow(), t("startTrip")),
      firstBoard && net.stops[firstBoard.stop].hd !== undefined ? h("button", { class: "btn btn-secondary", onclick: () => showStop(firstBoard.stop, firstBoard.leg) }, icon.stop(), t("seeStop")) : null,
    ),
    h("ol", { class: "timeline" }, steps),
    h("p", { class: "fine" }, t("estimates")),
  );
}
