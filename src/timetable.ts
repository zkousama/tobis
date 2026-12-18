// Published departures (the airport shuttle's timetable): which list applies on a day, and when the
// next bus passes a stop down the line.
import type { Timetable } from "./network.ts";

export const dayKey = (d: Date): keyof Timetable => {
  const w = d.getDay();
  return w === 0 ? "sun" : w === 6 ? "sat" : "mf";
};

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** Departures from the start of the line, in minutes from midnight of `day`: the day before (its late
 *  buses can still be on the road), the day itself and the next, each with its own list. */
export function departuresAround(tt: Timetable, day: Date): number[] {
  const out: number[] = [];
  for (let d = -1; d <= 1; d++) {
    const x = new Date(day.getFullYear(), day.getMonth(), day.getDate() + d);
    for (const s of tt[dayKey(x)]) {
      const m = minutes(s);
      if (Number.isFinite(m)) out.push(d * 1440 + m);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Minutes until the next bus passes a stop `offset` minutes from the start, for someone there at minute
 *  `at` (from midnight); undefined when none passes within `within` minutes. */
export function waitAt(deps: number[], offset: number, at: number, within = 180): number | undefined {
  for (const d of deps) {
    const pass = d + offset;
    if (pass >= at) return pass - at <= within ? pass - at : undefined;
  }
  return undefined;
}
