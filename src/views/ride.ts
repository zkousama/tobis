import type { RideLeg } from "../router.ts";
import { fmtDistance, fmtMinutes, getLang, t, sep } from "../i18n.ts";
import { h, lineBadge } from "../ui/dom.ts";
import { canSpeak, say, setSpeaking, speaking } from "../speak.ts";
import { RideTracker } from "../ride.ts";
import { asked, flush, setSharing, shouldAsk } from "../triptimes.ts";
import { report } from "../reports.ts";
import { appVersion, bmap, meEndpoint, net, nm, ride, setRide, state, vTo, towardTo } from "../app/state.ts";
import { plan } from "../app/plan.ts";
import { back } from "../app/nav.ts";
import { srLive } from "../app/chrome.ts";
import { facingDeg, noteFix, side } from "../compass.ts";
import { bearing, type LngLat } from "../geo.ts";
import { mustCross, stopLine, variantOf } from "./common.ts";
import { departFor } from "../depart.ts";
import type { Journey } from "../router.ts";

/**
 * The bus to catch, as one row: the line's badge, where it goes, and how often it comes. Where the line
 * has estimated passing times (the Trambus), the next one's minutes are the row's big number.
 */
const comma = () => (getLang() === "ar" ? "، " : ", ");

function busRow(j: Journey, leg: RideLeg) {
  const line = net.lines[leg.line];
  const d = departFor(net, j, new Date());
  const every = line.headway ? t("everyN", line.headway) : null;
  const mins = d.catchAt && d.line === leg.line ? Math.max(0, Math.round((d.catchAt.getTime() - Date.now()) / 60000)) : undefined;
  return h(
    "div",
    { class: `ride-bus${mins === undefined ? " freq-only" : ""}` },
    lineBadge(line.ref, line.colour, "lg"),
    h(
      "div",
      { class: "ride-bus-main" },
      h("span", { class: "ride-bus-to" }, towardTo(vTo(variantOf(leg)), false)),
      every ? h("span", { class: "ride-bus-every" }, every) : null,
    ),
    // The big figure only for a next-bus estimate; how often a line comes is the line under its destination.
    mins !== undefined
      ? h("div", { class: "ride-bus-eta" }, h("small", null, t("figInAbout")), h("b", null, fmtMinutes(mins * 60)))
      : null,
  );
}

export function rideBody(index: number) {
  const j = state.journeys[index];
  const box = h("div", { class: "ride" });
  const body = h("div", { class: "ride-body" });
  // Spoken announcements: a switch on this screen, remembered; turning it on also says so (which,
  // being a tap, is what lets an iPhone speak later in the ride).
  // A switch, as in Settings: the label never changes, the knob's side shows the state.
  const voiceBtn = h("button", { class: "btn btn-voice", type: "button", role: "switch" });
  const drawVoice = () => {
    voiceBtn.setAttribute("aria-checked", speaking() ? "true" : "false");
    voiceBtn.replaceChildren(h("span", null, t("voiceLabel")), h("span", { class: "switch" }));
  };
  voiceBtn.onclick = () => {
    setSpeaking(!speaking());
    drawVoice();
    if (speaking()) say(t("voiceOn"));
  };
  drawVoice();
  box.append(body, h("div", { class: canSpeak() ? "actions ride-actions" : "actions" }, canSpeak() ? voiceBtn : null, h("button", { class: "btn", onclick: back }, t("stopTrip"))), h("p", { class: "fine ride-fine" }, t("rideKeepOpen")));
  bmap?.setGuidance(true);
  // Once ever, on arriving after a bus: would the rider share ride times? Off unless they say yes.
  let asking = false;
  const askToShare = () => {
    if (asking || !shouldAsk() || !j.legs.some((l) => l.kind === "ride")) return;
    asking = true;
    asked();
    const card = h("div", { class: "ride-ask" });
    const answer = (yes: boolean) => {
      if (yes) {
        setSharing(true);
        void flush();
      }
      card.replaceChildren(h("p", { class: "fine", role: "status" }, t(yes ? "askShareYes" : "askShareNo")));
    };
    card.append(
      h("p", { class: "ride-ask-q" }, t("askShare")),
      h("p", { class: "fine" }, t("shareTimesNote")),
      h("div", { class: "actions two" }, h("button", { class: "btn", type: "button", onclick: () => answer(true) }, t("yes")), h("button", { class: "btn", type: "button", onclick: () => answer(false) }, t("no"))),
    );
    body.after(card);
  };
  // Once on the bus: was the stop where the map showed it? Asked once per stop on this phone, so the
  // answers riders give correct a stop's place (or confirm it) for everyone. Nothing about the rider.
  let stopCard: HTMLElement | undefined;
  const askStop = (stopIdx: number, lineRef: string) => {
    const id = String(net.stops[stopIdx].id);
    let done: string[] = [];
    try {
      done = JSON.parse(localStorage.getItem("stopChecked") ?? "[]");
    } catch {}
    if (stopCard || done.includes(id)) return;
    const card = h("div", { class: "ride-check" });
    const answer = (k: "here" | "across" | "moved") => {
      try {
        localStorage.setItem("stopChecked", JSON.stringify([...done, id].slice(-300)));
      } catch {}
      void report({ k, s: id, l: lineRef, av: appVersion });
      card.replaceChildren(h("p", { class: "fine", role: "status" }, t("stopThanks")));
      setTimeout(() => card.remove(), 4000);
    };
    card.append(
      h("p", { class: "ride-check-q" }, t("askStop")),
      h(
        "div",
        { class: "actions ride-ask-stop" },
        h("button", { class: "btn", type: "button", onclick: () => answer("here") }, t("stopYes")),
        h("button", { class: "btn", type: "button", onclick: () => answer("across") }, t("stopAcross")),
        h("button", { class: "btn", type: "button", onclick: () => answer("moved") }, t("stopElsewhere")),
      ),
    );
    stopCard = card;
    body.after(card);
  };
  // What was last said, so each announcement is made once.
  let said = "";
  // Spoken by the app when its voice is on; otherwise handed to the phone's screen reader, if one runs.
  const announce = (key: string, text: string) => {
    if (key === said) return;
    said = key;
    if (speaking()) say(text);
    else srLive.textContent = text;
  };
  const walkBand = new Map<number, number>(); // per walk: the nearest distance mark already said
  const onWay = new Set<number>(); // ride legs whose confirmation was said
  let zoomedFor = -1; // the walk the map has already zoomed in for
  setRide(new RideTracker(net, j, (u) => {
    if (u.me) bmap?.setMe(u.me, u.acc);
    // Close to the first stop, the map comes in close enough to show which side of the road it's on.
    const nearStop = j.legs[u.leg]?.kind === "walk" && u.leg + 1 < j.legs.length && u.remaining !== undefined && u.remaining < 300;
    // Walking to a stop: frame the rider and the stop together, a little below centre, so the "Wait here"
    // callout above the stop has room under the top controls.
    const wl = j.legs[u.leg];
    const target = wl?.kind === "walk" ? wl.to : undefined;
    const focus: typeof u.me = u.me && target && nearStop ? [(u.me[0] + target[0]) / 2, (u.me[1] + target[1]) / 2] : u.me;
    if (focus && (u.follow || nearStop)) bmap?.follow(focus, nearStop && zoomedFor !== u.leg ? 17.5 : undefined, nearStop ? 70 : 0);
    // Once there: from then on the rider may zoom out, and it's left alone.
    if (nearStop && (bmap?.zoom() ?? 0) >= 17) zoomedFor = u.leg;
    const leg = j.legs[u.leg];
    let main: Node;
    if (u.status === "nogps") main = h("p", null, t("noGps"));
    else if (!leg) {
      announce("arrived", t("sayArrived"));
      main = h("h2", { class: "ride-verb" }, t("arrive"));
      askToShare();
    }
    else if (leg.kind === "walk") {
      const next = j.legs[u.leg + 1] as RideLeg | undefined;
      const stop = next ? variantOf(next).stops[next.board] : undefined;
      // On the wrong side of the stop's road, by more than the GPS could be off: say to cross.
      const cross = stop !== undefined && !!u.me && u.remaining !== undefined && (u.acc ?? 99) <= 25 && mustCross(u.me, stop, u.remaining, Math.max(10, u.acc ?? 0));
      const here = u.remaining !== undefined && u.remaining < 40;
      // The verb is the headline: what to do now. Then where, then how far, then the bus to catch there.
      const verb = cross ? t("rideCross") : !next ? t("rideWalkDest") : here ? t("rideWaitHere") : t("rideWalkStop");
      // At most 3 parts: what's beside the stop, how far, how long. The area and compass stay on Trip.
      const near = stop !== undefined ? stopLine(stop, true, false)?.textContent?.trim() : "";
      const far = u.remaining !== undefined && u.me ? [fmtMinutes(u.remaining / 1.25), fmtDistance(u.remaining)] : [t("locating")];
      // Which way, from where the rider faces: only when the fix is good enough for it to mean something.
      if (u.me) noteFix(u.me, u.acc ?? 99);
      const face = facingDeg();
      const dir = u.me && u.remaining !== undefined && face !== undefined && u.remaining >= Math.max(15, (u.acc ?? 99) * 1.5) ? t(`side${side(bearing(u.me, leg.to as LngLat), face)}` as "side0") : undefined;
      // Said aloud: on the way, how far and which way, again at 400, 200, 100 and 50 m; at the stop, what's
      // beside it, the bus, and the other lines that stop there (the bus's number can't be read by everyone).
      if (here && !cross && next && stop !== undefined) {
        const nl = net.lines[next.line];
        const others = [...new Set(net.lines.filter((l, li) => li !== next.line && l.variants.some((x) => x.stops.includes(stop))).map((l) => (l.brt ? t("brt") : l.ref)))];
        announce(
          `board:${u.leg}`,
          [
            near ? t("sayAtStop", near) : "",
            t("sayBoard", nl.brt ? t("brt") : `${t("lineWord")} ${nl.ref}`, vTo(variantOf(next))),
            others.length ? t(others.length === 1 ? "sayAlsoHere1" : "sayAlsoHereN", others.join(", ")) : "",
          ].filter(Boolean).join(" "),
        );
      } else if (u.remaining !== undefined && u.me) {
        const band = Math.min(walkBand.get(u.leg) ?? Infinity, [50, 100, 200, 400].find((b) => u.remaining! <= b) ?? Infinity);
        walkBand.set(u.leg, band);
        const name = stop !== undefined ? nm(net.stops[stop].n) : nm(state.to?.label);
        // Spoken, the unit in full: an Arabic voice reads "م" as the letter, not as metres.
        const said = getLang() === "ar" ? fmtDistance(u.remaining).replace(/\u00a0كلم$/, " كيلومتر").replace(/\u00a0م$/, " متر") : fmtDistance(u.remaining);
        const what = [said, dir].filter(Boolean).join(comma());
        announce(`walk:${u.leg}:${band}:${cross}`, [cross ? t("sayCross") : "", t(next ? "sayToStop" : "sayToDest", name, what)].filter(Boolean).join(" "));
      }
      if (next && stop !== undefined) {
        const nl = net.lines[next.line];
        bmap?.setMeWalk(u.me ?? undefined, net.stops[stop].ll);
        // Within 300m of a stop that has a twin across the road, the twin is named too: the one not to wait at.
        const tw = net.stops[stop].tw;
        const away = tw !== undefined ? nl.variants.find((x) => x !== variantOf(next) && x.stops.includes(tw)) : undefined;
        const twin = tw !== undefined && u.remaining !== undefined && u.remaining < 300 ? { ll: net.stops[tw].ll, text: t("otherDirection"), badge: away ? (nl.brt ? "Trambus" : nl.ref) : undefined, to: away ? vTo(away) : undefined } : undefined;
        bmap?.setWaitTag({ ll: net.stops[stop].ll, text: t("waitHere"), colour: nl.colour, badge: nl.brt ? "Trambus" : nl.ref, to: vTo(variantOf(next)), twin });
      } else {
        bmap?.setWaitTag();
        bmap?.setMeWalk();
      }
      main = h(
        "div",
        null,
        h("h2", { class: "ride-verb" }, verb),
        h("p", { class: "ride-stop" }, h("bdi", null, stop !== undefined ? nm(net.stops[stop].n) : nm(state.to?.label))),
        h("p", { class: "ride-meta" }, [near, ...far].filter(Boolean).join(sep()), dir ? h("span", { class: "sr-only" }, `${comma()}${dir}`) : null),
        next ? busRow(j, next) : null,
      );
    } else {
      const line = net.lines[leg.line];
      const v = variantOf(leg);
      // On the bus, the first ride only: the stop it was caught at is the one the rider walked to.
      if (j.legs.findIndex((x) => x.kind === "ride") === u.leg && !line.taxi) askStop(v.stops[leg.board], line.ref);
      const left = u.stopsLeft ?? leg.alight - leg.board;
      const alert = left <= 1;
      const off = nm(net.stops[v.stops[leg.alight]].n);
      // The first thing said on the bus confirms it: the rider is moving along this line.
      const lead = onWay.has(u.leg) ? "" : `${t("sayOnWay", line.brt ? t("brt") : `${t("lineWord")} ${line.ref}`, vTo(v))} `;
      onWay.add(u.leg);
      if (left === 0) announce(`off:${u.leg}`, lead + t("sayGetOffNow", off));
      else if (left === 1) announce(`next-off:${u.leg}`, lead + t("sayGetOffNext", off));
      else if (u.nextStop !== undefined) announce(`next:${u.leg}:${u.nextStop}`, lead + t("sayNext", nm(net.stops[u.nextStop].n)));
      main = h(
        "div",
        null,
        h(
          "div",
          { class: "ride-bus" },
          lineBadge(line.ref, line.colour, "lg"),
          h("div", { class: "ride-bus-main" }, h("span", { class: "ride-bus-to" }, towardTo(vTo(v), false)), u.nextStop !== undefined ? h("span", { class: "ride-bus-every" }, `${t("nextIs")} · ${nm(net.stops[u.nextStop].n)}`) : null),
        ),
        h(
          "div",
          { class: alert ? "ride-alert" : "" },
          alert
            ? h("p", { class: "ride-big" }, left === 0 ? t("getOffNow") : t("getOffNext"))
            : h("p", { class: "ride-big" }, h("span", { class: "num" }, String(left)), h("small", null, t("stopsLeft"))),
          h("p", null, `${t("getOff")} `, h("strong", { class: "marked" }, nm(net.stops[v.stops[leg.alight]].n))),
        ),
      );
    }
    // Passed the stop, or not on this bus: said first, with a way out from where the rider is.
    if (u.warn && u.me) {
      const me = u.me;
      announce(`warn:${u.warn}:${u.leg}`, t(u.warn === "passed" ? "sayPassed" : "sayWrong"));
      main = h(
        "div",
        null,
        h(
          "div",
          { class: "ride-alert", role: "alert" },
          h("p", { class: "ride-big" }, t(u.warn === "passed" ? "warnPassed" : "warnWrong")),
          h("p", null, t("warnGetOff")),
          h("button", { class: "btn btn-on-alert", type: "button", onclick: () => ((state.from = meEndpoint(me)), plan()) }, t("replanHere")),
        ),
        main,
      );
    }
    body.replaceChildren(main);
  }));
  ride!.start();
  return box;
}
