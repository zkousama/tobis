// Which way the rider is facing, for directions said relative to them ("ahead on your right") instead
// of the compass ("head north-east"), which means little when you can't see the street. The phone's
// compass when it has one, else the way the rider has been walking.
import { bearing, dist, type LngLat } from "./geo.ts";

let facing: { deg: number; t: number } | undefined;
let walked: { deg: number; t: number } | undefined;
let lastFix: LngLat | undefined;
let on = false;

type IOSOrientation = DeviceOrientationEvent & { webkitCompassHeading?: number };
type IOSPermission = { requestPermission?: () => Promise<string> };

const onOrient = (e: Event) => {
  const o = e as IOSOrientation;
  // iPhone: the heading directly. Android: alpha on the absolute event counts anticlockwise from north.
  const deg = o.webkitCompassHeading ?? (o.absolute && o.alpha !== null ? (360 - o.alpha) % 360 : undefined);
  if (deg !== undefined && !Number.isNaN(deg)) facing = { deg, t: Date.now() };
};

/** Starts listening. Call it from the tap that starts the trip: an iPhone asks permission then. */
export function startCompass() {
  if (on || typeof window === "undefined") return;
  on = true;
  const listen = () => {
    window.addEventListener("deviceorientationabsolute", onOrient);
    window.addEventListener("deviceorientation", onOrient);
  };
  const ask = (globalThis.DeviceOrientationEvent as unknown as IOSPermission | undefined)?.requestPermission;
  if (ask) ask().then((r) => r === "granted" && listen(), () => {});
  else listen();
}

export function stopCompass() {
  if (!on) return;
  on = false;
  window.removeEventListener("deviceorientationabsolute", onOrient);
  window.removeEventListener("deviceorientation", onOrient);
  facing = walked = lastFix = undefined;
}

/** Each GPS fix: once the rider has moved 8 m with a fair fix, the way they walked. */
export function noteFix(me: LngLat, acc: number) {
  if (acc > 20) return;
  if (!lastFix) lastFix = me;
  else if (dist(lastFix, me) >= 8) {
    walked = { deg: bearing(lastFix, me), t: Date.now() };
    lastFix = me;
  }
}

/** Which way the rider faces now: the compass if it spoke in the last 3 s, else the last walk (30 s). */
export function facingDeg(now = Date.now()): number | undefined {
  if (facing && now - facing.t < 3000) return facing.deg;
  if (walked && now - walked.t < 30_000) return walked.deg;
  return undefined;
}

/**
 * Where a target lies relative to the way the rider faces, in 8 parts: 0 ahead, 1 ahead right, 2 right,
 * 3 behind right, 4 behind, 5 behind left, 6 left, 7 ahead left.
 */
export function side(toTarget: number, faceDeg: number): number {
  const rel = (((toTarget - faceDeg) % 360) + 360) % 360;
  return Math.round(rel / 45) % 8;
}
