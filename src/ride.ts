// Live guidance during a trip: where you are on the current leg, how many
// stops are left, and a buzz before the stop where you get off. GPS only, so it
// works offline.
import { dist, projectOnLine, sliceLine, type LngLat } from "./geo.ts";
import type { Network } from "./network.ts";
import type { Journey, RideLeg } from "./router.ts";
import { PaceLearner } from "./pace.ts";
import { flush, keep, LegTimer, sharing } from "./triptimes.ts";
import { startCompass, stopCompass } from "./compass.ts";

export interface RideUpdate {
  status: "ok" | "nogps" | "waiting";
  leg: number; // index into journey.legs; legs.length means arrived
  me?: LngLat;
  acc?: number;
  follow: boolean;
  remaining?: number; // metres left on a walking leg
  stopsLeft?: number; // stops until the one to get off at (1 = next stop)
  nextStop?: number; // stop index
  // Something's off: the bus went past the rider's stop, or the rider is on a bus that isn't this one.
  warn?: "passed" | "wrong";
}

const ON_LINE = 60; // metres from the line to count as on the bus
const PASSED = 25; // metres past a stop to count it as passed
const BUS_SPEED = 4.5; // m/s: faster than anyone walks (16 km/h), so the rider is in a vehicle
const STILL_FAST = 25_000; // ms: a bus held at a light or a stop is still the bus
export class RideTracker {
  private watch?: number;
  private wake?: WakeLockSentinel;
  private leg = 0;
  private lastAlert = Infinity;
  private pace = new PaceLearner();
  private net: Network;
  private j: Journey;
  private cb: (u: RideUpdate) => void;
  private timers = new Map<number, LegTimer>(); // ride legs' measured times (only when sharing)
  private last?: { me: LngLat; t: number; acc: number };
  private fastAt = -Infinity; // when the rider last moved at a vehicle's speed
  private atBoard?: number; // when the rider was last at the stop to board
  private offSince?: number; // since when, on the bus, the rider is off the line
  private warned?: string;

  constructor(net: Network, j: Journey, cb: (u: RideUpdate) => void) {
    this.net = net;
    this.j = j;
    this.cb = cb;
  }

  start() {
    // Asked here, in the tap that starts the trip: an iPhone only asks for the compass on a tap.
    startCompass();
    this.cb({ status: "waiting", leg: 0, follow: false });
    if (!navigator.geolocation) return this.cb({ status: "nogps", leg: this.leg, follow: false });
    this.watch = navigator.geolocation.watchPosition(
      (p) => this.update([p.coords.longitude, p.coords.latitude], p.coords.accuracy),
      () => this.cb({ status: "nogps", leg: this.leg, follow: false }),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
    );
    navigator.wakeLock?.request("screen").then((w) => (this.wake = w), () => {});
  }

  stop() {
    if (this.watch !== undefined) {
      navigator.geolocation.clearWatch(this.watch);
      this.pace.save();
    }
    for (const k of this.timers.keys()) this.endLeg(k); // deleting while iterating a Map is safe
    void flush();
    stopCompass();
    this.wake?.release().catch(() => {});
    this.watch = undefined;
  }

  /** The timer for ride leg `k`, when the rider shares ride times. */
  private timer(k: number): LegTimer | undefined {
    const leg = this.j.legs[k];
    if (leg?.kind !== "ride" || !sharing()) return undefined;
    let t = this.timers.get(k);
    if (!t) {
      const line = this.net.lines[leg.line];
      const v = line.variants[leg.variant];
      t = new LegTimer(line.ref, String(v.rel), v.stops.map((i) => String(this.net.stops[i].id)), v.along, leg.board, leg.alight);
      this.timers.set(k, t);
    }
    return t;
  }
  private endLeg(k: number) {
    const t = this.timers.get(k);
    if (!t) return;
    keep(t.records());
    this.timers.delete(k);
  }

  /** Where `me` sits along a ride leg, in metres along the line's shape. */
  private along(leg: RideLeg, me: LngLat) {
    const v = this.net.lines[leg.line].variants[leg.variant];
    const from = Math.max(0, v.along[leg.board] - 300);
    // Well past the stop too: a rider still on the bus there has missed it, and should hear so.
    const part = sliceLine(v.shape, from, v.along[leg.alight] + 1500);
    const pr = projectOnLine(part, me);
    return { along: from + pr.along, offset: pr.offset, v };
  }

  /** Moving like a vehicle now, or a moment ago (from two GPS fixes a few seconds apart). */
  private speed(me: LngLat, acc: number, now: number) {
    const p = this.last;
    if (!p || now - p.t > 30_000) this.last = { me, t: now, acc };
    else if (now - p.t >= 3000) {
      if (Math.max(acc, p.acc) <= 50 && dist(p.me, me) / ((now - p.t) / 1000) > BUS_SPEED) this.fastAt = now;
      this.last = { me, t: now, acc };
    }
    return now - this.fastAt < STILL_FAST;
  }

  update(me: LngLat, acc: number, now = Date.now()) {
    const legs = this.j.legs;
    const fast = this.speed(me, acc, now);
    let warn: RideUpdate["warn"];
    // Move on to the next leg once the current one is clearly done.
    for (let guard = 0; guard < legs.length && this.leg < legs.length; guard++) {
      const leg = legs[this.leg];
      const next = legs[this.leg + 1];
      if (leg.kind === "walk") {
        if (next?.kind === "ride") {
          const a = this.along(next, me);
          const boardLL = this.net.stops[a.v.stops[next.board]].ll;
          if (dist(me, boardLL) < 40) {
            this.atBoard = now;
            this.timer(this.leg + 1)?.atStop(now);
          }
          // Was at the stop, now riding away and not along this line: another bus, or the other way.
          if (this.atBoard !== undefined && now - this.atBoard < 20 * 60_000 && fast && dist(me, boardLL) > 250 && (a.offset >= ON_LINE || a.along < a.v.along[next.board])) warn = "wrong";
          if (a.offset < ON_LINE) this.timer(this.leg + 1)?.track(a.along, now, acc, false);
          if (a.offset < ON_LINE && a.along > a.v.along[next.board] + 80) {
            this.leg++;
            continue;
          }
        } else if (dist(me, leg.to) < 25) {
          this.leg++;
          continue;
        }
      } else {
        const a = this.along(leg, me);
        const beyond = a.along > a.v.along[leg.alight] + 60;
        // Still on the bus past the stop (on the line, at a bus's speed): say so instead of moving on.
        if (beyond && a.offset < ON_LINE && fast) {
          warn = "passed";
          break;
        }
        if (beyond || (a.offset > 150 && dist(me, this.net.stops[a.v.stops[leg.alight]].ll) < 200)) {
          this.endLeg(this.leg);
          this.leg++;
          continue;
        }
      }
      break;
    }

    // A long buzz the first time each warning comes up on a leg.
    const wkey = warn && `${warn}:${this.leg}`;
    if (wkey && wkey !== this.warned) navigator.vibrate?.([600, 200, 600]);
    this.warned = wkey ?? this.warned;

    const leg = legs[this.leg];
    if (!leg) return this.cb({ status: "ok", leg: this.leg, me, acc, follow: true });
    if (leg.kind === "walk") {
      if (!fast) this.pace.add(me, acc, now);
      return this.cb({ status: "ok", leg: this.leg, me, acc, follow: true, remaining: dist(me, leg.to), ...(warn ? { warn } : {}) });
    }

    if (warn === "passed") return this.cb({ status: "ok", leg: this.leg, me, acc, follow: true, warn });
    const { along, offset, v } = this.along(leg, me);
    // On the bus, off its line for a minute while moving: not this bus, or a detour. Said once it lasts.
    if (offset > 150 && fast) this.offSince ??= now;
    else if (offset < ON_LINE) this.offSince = undefined;
    if (!warn && this.offSince !== undefined && now - this.offSince > 60_000) warn = "wrong";
    // Where the bus is, for the stop-to-stop times (only when sharing).
    const timer = offset < ON_LINE ? this.timer(this.leg) : undefined;
    timer?.track(along, now, acc);
    let nextIdx = leg.alight;
    for (let i = leg.board; i <= leg.alight; i++)
      if (v.along[i] > along - PASSED) {
        nextIdx = i;
        break;
      }
    const atAlight = Math.abs(v.along[leg.alight] - along) < 40 || dist(me, this.net.stops[v.stops[leg.alight]].ll) < 40;
    const stopsLeft = atAlight ? 0 : Math.max(1, leg.alight - nextIdx + 1);
    // Like Moovit: a light buzz 2 stops out, a stronger one at the last stop, a long one at yours.
    if (stopsLeft < this.lastAlert && stopsLeft <= 2) {
      navigator.vibrate?.(stopsLeft === 0 ? [400, 150, 400, 150, 400] : stopsLeft === 1 ? [250, 120, 250] : [120]);
    }
    this.lastAlert = Math.min(this.lastAlert, stopsLeft);
    this.cb({ status: "ok", leg: this.leg, me, acc, follow: true, stopsLeft, nextStop: v.stops[nextIdx], ...(warn ? { warn } : {}) });
  }
}
