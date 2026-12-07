import { waitFor, type Journey, type RideLeg } from "../router.ts";
import { nextPasses } from "../passes.ts";
import type { Line } from "../network.ts";
import { dist, onFarSide, type LngLat } from "../geo.ts";
import { fmtMinutes, getLang, t, sep } from "../i18n.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { fmtDH, hasCard, setHasCard, tripFare } from "../fares.ts";
import { bmap, current, keepName, net, nm, state, vEnds } from "../app/state.ts";
import { back } from "../app/nav.ts";
import { startTime } from "../app/plan.ts";
import { departFor, shownMinutes } from "../depart.ts";
import { openReport } from "./report.ts";

// Pieces several screens share.
export function header(title: Node | string, sub?: Node | string | null) {
  return h(
    "div",
    { class: "view-head" },
    h("button", { class: "icon-btn", "aria-label": t("back"), onclick: back }, icon.back()),
    h("div", { class: "view-title" }, h("h2", null, title), sub ? h("p", { class: "muted" }, sub) : null),
  );
}

export function dataNote() {
  const d = net.osmTimestamp ? new Date(net.osmTimestamp) : undefined;
  const lang = getLang() === "ar" ? "ar-MA" : getLang();
  return h(
    "p",
    { class: "fine" },
    h("a", { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener" }, "© OpenStreetMap"),
    ` · Protomaps · Overture. ${t("dataFrom")} ${d ? d.toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }) : "?"}. ${t("estimates")}`,
  );
}

export function linesAt(stop: number, max = 99) {
  const refs = new Map<number, string>();
  const s = net.stops[stop];
  net.stops.forEach((o, oi) => {
    if (oi !== stop && !(o.n.d === s.n.d && dist(o.ll, s.ll) < 120)) return;
    net.lines.forEach((l, li) => l.variants.forEach((v) => v.stops.includes(oi) && refs.set(li, l.ref)));
  });
  const items = [...refs.keys()].slice(0, max);
  return h("span", { class: "badges" }, items.map((li) => lineBadge(net.lines[li].ref, net.lines[li].colour)), refs.size > max ? h("small", { class: "muted" }, `+${refs.size - max}`) : null);
}

export function legChips(j: Journey) {
  const parts: Node[] = [];
  j.legs.forEach((l, i) => {
    if (i) parts.push(h("span", { class: "chev" }, icon.chevron()));
    if (l.kind === "walk") parts.push(h("span", { class: "walk-chip" }, icon.walk(), h("span", { class: "walk-chip-t" }, fmtMinutes(Math.max(60, l.seconds)))));
    else parts.push(lineBadge(net.lines[l.line].ref, net.lines[l.line].colour));
  });
  return h("div", { class: "legs" }, parts);
}

export const variantOf = (l: RideLeg) => net.lines[l.line].variants[l.variant];

export const journeyFare = (j: Journey) => tripFare(net, j);

export function settingToggle(label: string, on: () => boolean, flip: () => void) {
  const b = h(
    "button",
    {
      class: "setting-row",
      role: "switch",
      "aria-checked": on() ? "true" : "false",
      onclick: () => {
        flip();
        b.setAttribute("aria-checked", on() ? "true" : "false");
      },
    },
    h("span", { class: "setting-label" }, label),
    h("span", { class: "switch" }),
  );
  return b;
}

// The card a journey needs and the rider hasn't said they own (the Trambus card).
export function cardDue(j: Journey | undefined): number | undefined {
  if (!j) return;
  for (const l of j.legs) {
    if (l.kind !== "ride") continue;
    const line = net.lines[l.line];
    if (line.fare?.kind === "flat" && line.fare.firstCard && !hasCard(line.ref)) return line.fare.firstCard;
  }
}
// What the card is, and a way to say you have it.
export function cardNote(ref: string, first: number, ride: number, onChange: () => void) {
  const on = hasCard(ref);
  return h(
    "div",
    { class: "card-note" },
    h("p", null, t("cardFirst", fmtDH(first + ride), fmtDH(ride))),
    h(
      "button",
      {
        class: `chip-toggle${on ? " on" : ""}`,
        "aria-pressed": on ? "true" : "false",
        onclick: () => {
          setHasCard(ref, !hasCard(ref));
          onChange();
        },
      },
      h("span", { class: "tick" }, icon.check()),
      t("haveCard"),
    ),
  );
}

export function previewTrip(i: number) {
  const j = state.journeys[i];
  if (!j) return;
  // The other bus trips on offer go on the map too, faint, as a maps app shows them.
  const alts = current().name === "results" ? state.journeys.filter((x, k) => k !== i && x.rides > 0) : [];
  // On Ride the rider's own dot is the start: no second pin under it.
  bmap?.showTrip(j, current().name === "ride" ? undefined : state.from?.ll, state.to?.ll, { board: "", alight: t("getOff"), origin: nm(state.from?.label), dest: nm(state.to?.label) }, alts);
  if (current().name !== "results") return;
  // Each bus trip labelled on the map with its time and lines; tapping one chooses it, as in a maps app.
  state.journeys.forEach((x, k) => {
    if (!x.rides) return;
    const d = departFor(net, x, startTime());
    const minutes = shownMinutes(d);
    // "Ligne 3", "Lignes 3 › 5", "Trambus › 8B": a bare number on a map says nothing.
    const rides = x.legs.filter((l): l is RideLeg => l.kind === "ride").map((l) => net.lines[l.line]);
    const named = rides.map((l) => (l.brt ? t("brt") : l.ref)).join(" › ");
    const lines = rides.some((l) => l.brt) ? named : `${rides.length > 1 ? t("lines") : t("lineWord")} ${named}`;
    bmap?.callout(x, fmtMinutes(minutes * 60), lines, k === i, () => chooseTrip(k));
  });
  markChosen(i);
}
/** Choose a trip from its callout on the map: show it, and bring its card into view. */
function chooseTrip(k: number) {
  previewTrip(k);
  document.querySelector<HTMLElement>(`.option[data-j="${k}"]`)?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
function markChosen(k: number) {
  document.querySelectorAll<HTMLElement>(".option[data-j]").forEach((el) => el.classList.toggle("chosen", el.dataset.j === String(k)));
}

/**
 * Where a stop is: its neighbourhood, and with `landmark` the nearest place to look for (where the
 * rider has to find the stop itself: its own screen, where to board or get off). In a list of
 * stops the landmark is left out: it's nearly always a pharmacy, and it repeats on every row.
 */
export function stopLine(stop: number, landmark = true, withArea = true) {
  const s = net.stops[stop];
  // Where a stop has a twin across the road, what's in sight is what tells the two apart: a place next
  // to this one, else the one beside the twin, which is across the road from here.
  const twin = s.tw !== undefined ? net.stops[s.tw] : undefined;
  const across = !landmark ? undefined : s.na && s.near !== undefined ? net.places[s.near] : !s.nc && twin?.nc && !twin.na && twin.near !== undefined ? net.places[twin.near] : undefined;
  const near = landmark && !across && s.near !== undefined ? net.places[s.near] : undefined;
  // The area, unless the stop's name already says it ("Les Amicales Mosquée" in Les Amicales).
  const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const areaRaw = withArea && s.area !== undefined ? net.places[s.area] : undefined;
  // Compared on the data's Latin names, in every language, so the test doesn't depend on which script a
  // name is shown in; a landmark that already carries the area's name drops it too.
  const latin = (n: (typeof s)["n"]) => fold(n.d ?? n.fr ?? nm(n));
  const shown = [s.n, (across ?? near)?.n].filter((n) => n !== undefined);
  const area = areaRaw && !shown.some((n) => latin(n).includes(latin(areaRaw.n)) || latin(areaRaw.n).includes(latin(n))) ? areaRaw : undefined;
  const iso = (x: string) => `\u2068${x}\u2069`;
  const bits = [across ? `${t("across")} ${iso(nm(across.n))}` : near ? `${t("near")} ${iso(nm(near.n))}` : null, area ? iso(nm(area.n)) : null].filter(Boolean);
  return bits.length ? h("small", { class: "muted" }, bits.join(sep())) : null;
}

export function segmented<T extends string>(options: { id: T; label: string; lang?: string }[], currentId: T, pick: (id: T) => void) {
  return h(
    "div",
    { class: "segmented" },
    options.map((o) => h("button", { class: o.id === currentId ? "on" : "", lang: o.lang, "aria-pressed": o.id === currentId ? "true" : "false", onclick: () => pick(o.id) }, o.label)),
  );
}

// "15 juil. 2026", in the reader's language.
const fmtDate = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat(getLang() === "ar" ? "ar-MA" : getLang(), { day: "numeric", month: "short", year: "numeric" }).format(d);
};

/**
 * What isn't settled about a line: a change riders report that nobody confirms, a change announced but
 * not drawn yet, or a route drawn from an announcement. Short: one line each. `brief` (in a trip's
 * steps) leaves out the stops not on the map yet.
 */
export function lineNotices(l: Pick<Line, "ref" | "notices">, brief = false) {
  const say = (x: string | Partial<Record<"fr" | "ar" | "en", string>>) => (typeof x === "string" ? x : (x[getLang()] ?? x.en ?? x.fr ?? ""));
  if (!l.notices?.length) return null;
  return h(
    "div",
    { class: "tip tip-unconfirmed", role: "note" },
    icon.info(),
    h("span", null, ...l.notices.map((n) =>
      n.what === "drawn"
        ? h("span", { class: "notice-line" }, t("drawnRoute", fmtDate(n.date)), !brief && n.missing?.length ? ` ${t("notPlaced", n.missing.map(say).join(", "))}` : "")
        : n.confirmed
          ? h("span", { class: "notice-line" }, t("announcedChange", say(n.text)), " ", h("small", null, t("announcedBy", n.source, fmtDate(n.date))))
          : h("span", { class: "notice-line" }, t("unconfirmedChange", say(n.text)), " ", h("small", null, t("reportedBy", fmtDate(n.date)))),
    )),
  );
}

/** "Data: ALSA site, 2026-11-03" and a way to say something's wrong. */
export function provenanceLine(l: Pick<Line, "ref" | "brt" | "sources">) {
  const src = l.sources?.map((s) => `${s.name} (${s.date})`).join(", ");
  return h("p", { class: "fine provenance" }, src ? `${t("lineDataFrom", src)} · ` : "", reportButton({ l: l.ref }, l.brt ? t("brt") : `${t("lineWord")} ${l.ref}`));
}

/** "Signaler une erreur" about a line or a stop: opens the report sheet, in the app. */
export function reportButton(about: { l: string } | { s: string }, what: string) {
  return h("button", { class: "link report-open", type: "button", "aria-haspopup": "dialog", onclick: () => openReport(about, what) }, t("reportError"));
}

/** A prefilled GitHub issue (the "data correction" form), for those who'd rather write there. */
export function reportUrl(ref?: string) {
  const q = new URLSearchParams({ template: "data-correction.yml", title: ref ? `Line ${ref}: ` : "Data: ", ...(ref ? { line: ref } : {}) });
  return `https://github.com/zkousama/tobis/issues/new?${q}`;
}

/** Whether someone at `from`, a short walk away, must cross the road to wait at `stop`. */
export const mustCross = (from: LngLat, stop: number, walkMetres: number, margin?: number) => onFarSide(from, net.stops[stop], walkMetres, margin);

/**
 * The lines you can board at a stop, in one order everywhere (Home's departures and the stop page):
 * the soonest estimated pass first, then the most frequent. A pass more than an hour away isn't shown
 * (in practice the Trambus before it starts).
 */
export function departuresAt(si: number, now = new Date()) {
  const rows: { li: number; vi: number; inMin?: number; passes: Date[]; every: number }[] = [];
  net.lines.forEach((l, li) =>
    l.variants.forEach((v, vi) => {
      const at = v.stops.indexOf(si);
      if (at < 0 || at >= v.stops.length - 1 || l.taxi) return;
      const passes = nextPasses(l, vi, at, now).filter((p) => p.getTime() - now.getTime() <= 3600_000);
      const inMin = passes.length ? Math.max(0, Math.round((passes[0].getTime() - now.getTime()) / 60000)) : undefined;
      rows.push({ li, vi, inMin, passes, every: l.headway ?? Math.max(1, Math.round((waitFor(l) * 2) / 60)) });
    }),
  );
  return rows.sort((a, b) => (a.inMin ?? 1e9) - (b.inMin ?? 1e9) || a.every - b.every);
}

/** A line's two ends for display. In Darija each end is its own isolated run inside one right-to-left line,
 *  so a Latin end and a wrapped Arabic one keep their places: "المركز… – Moukaouama…" reads right to left. */
export function endsEl(v: { from: string; to: string; ar?: { from?: string; to?: string } }, prefix?: string) {
  if (getLang() !== "ar") return h("span", null, keepName(prefix ? `${prefix}${sep()}${vEnds(v)}` : vEnds(v)));
  const from = keepName(v.ar?.from || v.from), to = keepName(v.ar?.to || v.to);
  return h("span", { dir: "rtl" }, prefix ? `${prefix}${sep()}` : null, h("bdi", null, from), " – ", h("bdi", null, to));
}
