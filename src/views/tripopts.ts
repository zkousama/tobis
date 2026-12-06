// The controls between the two fields and the trip options, like a maps app:
// when you leave (now, at a time, or arrive by a time), which ways to travel and
// which lines to leave out, and the stops you chose to walk to or get off at.
import { fmtMinutes, getLang, t } from "../i18n.ts";
import { DETOUR, WALK_SPEED } from "../router.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { net, nm, render, router, state } from "../app/state.ts";
import { setSheet } from "../app/nav.ts";
import { avoidedLines, plan, setAvoided, setMode, skipBrt, skipBus } from "../app/plan.ts";
import { header, linesAt } from "./common.ts";
import { getPrefs, prefsChanged, routeOf, routePrefs, savePrefs, type RoutePref } from "../app/prefs.ts";
import { DEFAULT_VOT } from "../compare.ts";

/** "07:30", 24-hour in every language, as timetables in Morocco are written. */
export const clock = (d: Date) => `⁦${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}⁩`;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
function dayLabel(d: Date) {
  const days = Math.round((dayStart(d).getTime() - dayStart(new Date()).getTime()) / 86400_000);
  if (days === 0) return t("today");
  if (days === 1) return t("tomorrow");
  // Weekday then day, in every language: "Tue 8", "mar. 8", "الثلاثاء 8".
  const lg = getLang();
  const wd = new Intl.DateTimeFormat(lg === "ar" ? "ar-MA" : lg, { weekday: lg === "ar" ? "long" : "short" }).format(d);
  return `${wd} ${d.getDate()}`;
}
/** What the "when" chip says: "Partir maintenant", "Départ 07:30 · demain", "Arrivée avant 08:00". */
export function whenSummary() {
  const w = state.when;
  if (w.mode === "now") return t("whenNow");
  const d = new Date(w.at);
  const day = dayStart(d).getTime() === dayStart(new Date()).getTime() ? "" : ` · ${dayLabel(d)}`;
  return `${t(w.mode === "depart" ? "whenSummaryDepart" : "whenSummaryArrive", clock(d))}${day}`;
}
/** How many options the rider changed: shown on the "Options" chip. */
export function optionsCount() {
  return avoidedLines().filter((r) => net.lines.some((l) => l.ref === r)).length + (skipBrt() ? 1 : 0) + (skipBus() ? 1 : 0) + (prefsChanged(getPrefs()) ? 1 : 0);
}

let openPanel: "when" | "options" | null = null;
let whenStage: "menu" | "pick" = "menu"; // the 3 choices first; the time once "Leave at" or "Arrive by" is chosen
let avoidOpen = false; // the grid of lines to avoid, folded until asked for
export const tripPanelOpen = () => openPanel !== null;

export function tripControls() {
  const whenPanel = h("div", { class: `trip-panel${whenStage === "menu" ? " when-pop" : ""}`, hidden: openPanel !== "when" }, whenBody());
  const optPanel = h("div", { class: "trip-panel", hidden: openPanel !== "options" }, optionsBody());
  const toggle = (which: "when" | "options" | null) => {
    openPanel = which;
    whenPanel.hidden = openPanel !== "when";
    optPanel.hidden = openPanel !== "options";
    row.querySelectorAll<HTMLElement>(".trip-chip[aria-expanded]").forEach((c) => c.setAttribute("aria-expanded", c.dataset.panel === openPanel ? "true" : "false"));
  };
  closePanel = () => (toggle(null), setSheet("half"));
  const chip = (which: "when" | "options", ic: HTMLElement, label: string, on: boolean) =>
    h(
      "button",
      {
        class: `chip-toggle trip-chip${on ? " on" : ""}`,
        "data-panel": which,
        "aria-expanded": openPanel === which ? "true" : "false",
        onclick: () => {
          if (which === "when" && openPanel !== "when") {
            whenStage = "menu";
            whenPanel.replaceChildren(whenBody());
            whenPanel.classList.add("when-pop");
          }
          toggle(openPanel === which ? null : which);
          // On a phone, room for the options and the trips they change; the time needs no more than half.
          setSheet(openPanel === "options" ? "full" : "half");
        },
      },
      ic,
      h("span", null, label),
      icon.caretDown(),
    );
  const n = optionsCount();
  const picked = [
    state.boardStop !== undefined ? pickedChip(t("boardAt", nm(net.stops[state.boardStop].n)), () => (state.boardStop = undefined)) : null,
    state.alightStop !== undefined ? pickedChip(t("alightAt", nm(net.stops[state.alightStop].n)), () => (state.alightStop = undefined)) : null,
  ];
  const row = h(
    "div",
    { class: "trip-chips" },
    chip("when", icon.clock(), whenSummary(), state.when.mode !== "now"),
    chip("options", icon.bus(), n ? t("optionsCount", n) : t("options"), n > 0),
    ...picked,
  );
  return h("div", { class: "trip-controls" }, row, whenPanel, optPanel);
}
let closePanel = () => {};

// A stop the rider chose, with a cross to let the app choose again.
function pickedChip(label: string, clear: () => void) {
  return h(
    "button",
    {
      class: "chip-toggle trip-chip on",
      "aria-label": `${label} · ${t("close")}`,
      onclick: () => {
        clear();
        plan();
      },
    },
    icon.stop(),
    h("span", null, label),
    icon.close(),
  );
}

// The panel's last line: "Fermer", and what else belongs there (reset).
const panelEnd = (...extra: (HTMLElement | null)[]) =>
  h("div", { class: "panel-end" }, ...extra, h("button", { class: "btn btn-primary panel-done", type: "button", onclick: () => closePanel() }, t("done")));

/**
 * When: now, leave at, or arrive by, as in every maps app. A time picked changes the trips at once (no
 * "Apply"): a big time with a quarter of an hour either side, and the day as a choice of three.
 */
function whenBody() {
  const w = state.when;
  const at = w.mode === "now" ? roundUp(new Date()) : new Date(w.at);
  const set = (mode: "now" | "depart" | "arrive", d: Date) => {
    state.when = mode === "now" ? { mode: "now" } : { mode, at: d.getTime() };
    openPanel = mode === "now" ? null : "when";
    plan();
  };
  const mode = w.mode;
  const later = mode !== "now";
  const step = (min: number) => () => set(mode, new Date(at.getTime() + min * 60_000));
  const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const time = h("input", {
    type: "time",
    class: "time-input",
    "aria-label": t("time"),
    value: hhmm,
    step: 300,
    onclick: () => (time as HTMLInputElement).showPicker?.(),
    // "change", not "input": the phone's wheels send it once, when they close.
    onchange: () => {
      const [hh, mm] = time.value.split(":").map(Number);
      if (Number.isNaN(hh) || Number.isNaN(mm)) return;
      const d = new Date(at);
      d.setHours(hh, mm, 0, 0);
      set(mode, d);
    },
  });
  const today = dayStart(new Date());
  const days = [0, 1, 2].map((k) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + k));
  const dayChips = days.map((d) => {
    const on = dayStart(at).getTime() === d.getTime();
    return h(
      "button",
      {
        class: `chip-toggle day-chip${on ? " on" : ""}`,
        type: "button",
        "aria-pressed": on ? "true" : "false",
        onclick: () => {
          const x = new Date(at);
          x.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
          set(mode, x);
        },
      },
      dayLabel(d),
    );
  });
  const choose = (id: "now" | "depart" | "arrive") => {
    if (id !== "now") whenStage = "pick";
    set(id, at);
  };
  const choice = (id: "now" | "depart" | "arrive", label: string) =>
    h(
      "button",
      { class: "radio-row", type: "button", role: "radio", "aria-checked": mode === id ? "true" : "false", onclick: () => choose(id) },
      h("span", { class: "radio-dot", "aria-hidden": "true" }),
      h("span", null, label),
    );
  if (whenStage === "menu" || !later)
    return h(
      "div",
      { class: "radio-group when-menu", role: "radiogroup", "aria-label": t("time") },
      choice("now", t("whenNowShort")),
      choice("depart", `${t("whenDepart")}…`),
      choice("arrive", `${t("whenArrive")}…`),
    );
  // One row, as in a maps app: ‹ a quarter of an hour earlier, the time (a tap opens the phone's wheel),
  // › a quarter later, then Done. The day under it.
  return h(
    "div",
    { class: "when-pick" },
    h(
      "div",
      { class: "when-row" },
      h(
        "div",
        { class: "when-time" },
        h("button", { class: "step-btn", type: "button", "aria-label": t("earlier"), onclick: step(-15) }, icon.back()),
        h("label", { class: "time-tap" }, time, h("span", { class: "time-caret", "aria-hidden": "true", onclick: () => (time as HTMLInputElement).showPicker?.() }, icon.caretDown())),
        h("button", { class: "step-btn", type: "button", "aria-label": t("later15"), onclick: step(15) }, icon.chevron()),
      ),
      h(
        "button",
        {
          class: "btn btn-primary panel-done when-done",
          type: "button",
          onclick: () => {
            whenStage = "menu";
            closePanel();
          },
        },
        t("done"),
      ),
    ),
    h("div", { class: "day-chips" }, dayChips),
  );
}
const roundUp = (d: Date) => new Date(Math.ceil(d.getTime() / 300_000) * 300_000);

/** Options: which route (one of three), which ways to travel (both on by default), lines to leave out (folded). */
function optionsBody() {
  const avoided = new Set(avoidedLines());
  const replanSoon = () => {
    openPanel = "options";
    plan();
  };
  const route = routeOf(getPrefs());
  const radio = (id: RoutePref, label: string) =>
    h(
      "button",
      {
        class: "radio-row",
        type: "button",
        role: "radio",
        "aria-checked": route === id ? "true" : "false",
        onclick: () => {
          savePrefs({ ...getPrefs(), ...routePrefs(id) });
          openPanel = "options";
          render();
        },
      },
      h("span", { class: "radio-dot", "aria-hidden": "true" }),
      h("span", null, label),
    );
  const mode = (label: string, ic: HTMLElement | null, on: boolean, flip: () => void) =>
    h(
      "button",
      { class: `chip-toggle mode-chip${on ? " on" : ""}`, type: "button", "aria-pressed": on ? "true" : "false", onclick: () => (flip(), replanSoon()) },
      h("span", { class: "tick", "aria-hidden": "true" }, icon.check()),
      ic,
      h("span", null, label),
    );
  const lineButtons = net.lines
    .filter((l) => !l.taxi)
    .map((l) =>
      h(
        "button",
        {
          class: `avoid-line${avoided.has(l.ref) ? " off" : ""}`,
          "aria-pressed": avoided.has(l.ref) ? "true" : "false",
          "aria-label": `${l.brt ? t("brt") : l.ref}: ${avoided.has(l.ref) ? t("avoided") : t("allowed")}`,
          onclick: () => {
            if (avoided.has(l.ref)) avoided.delete(l.ref);
            else avoided.add(l.ref);
            setAvoided([...avoided]);
            replanSoon();
          },
        },
        lineBadge(l.brt ? "BHNS" : l.ref, l.colour, "sm"),
        avoided.has(l.ref) ? h("span", { class: "avoid-x", "aria-hidden": "true" }, icon.close()) : null,
      ),
    );
  const avoidedNow = net.lines.filter((l) => avoided.has(l.ref)).map((l) => (l.brt ? t("brt") : l.ref));
  const grid = h("div", { class: "avoid-more", hidden: !avoidOpen }, h("p", { class: "fine" }, t("avoidLinesHint")), h("div", { class: "avoid-grid" }, lineButtons));
  const avoidRow = h(
    "button",
    {
      class: "avoid-toggle",
      type: "button",
      "aria-expanded": avoidOpen ? "true" : "false",
      onclick: () => {
        avoidOpen = !avoidOpen;
        grid.hidden = !avoidOpen;
        avoidRow.setAttribute("aria-expanded", avoidOpen ? "true" : "false");
      },
    },
    h("span", { class: "avoid-title" }, t("avoidLinesTitle")),
    h("span", { class: "avoid-sum" }, avoidedNow.length ? avoidedNow.join(", ") : t("noneAvoided")),
    icon.chevron(),
  );
  return h(
    "div",
    null,
    h("h3", { class: "section-title label" }, t("routeTitle")),
    h("div", { class: "radio-group", role: "radiogroup", "aria-label": t("routeTitle") }, radio("best", t("routeBest")), radio("changes", t("routeChanges")), radio("walk", t("routeWalk"))),
    h("h3", { class: "section-title label" }, t("modes")),
    h(
      "div",
      { class: "mode-chips" },
      mode(t("modeBus"), icon.bus(), !skipBus(), () => setMode("skipBus", !skipBus())),
      mode(t("brt"), icon.tram(), !skipBrt(), () => setMode("skipBrt", !skipBrt())),
    ),
    avoidRow,
    grid,
    panelEnd(
      optionsCount()
        ? h(
            "button",
            {
              class: "link link-quiet",
              type: "button",
              onclick: () => {
                setAvoided([]);
                setMode("skipBrt", false);
                setMode("skipBus", false);
                savePrefs({ vot: DEFAULT_VOT, ...routePrefs("best") });
                replanSoon();
              },
            },
            t("resetOptions"),
          )
        : null,
    ),
  );
}

/** Pick the stop to walk to (board) or to get off at (alight), like moving the route in a maps app. */
export function pickStopBody(which: "board" | "alight") {
  const end = which === "board" ? state.from : state.to;
  const chosen = which === "board" ? state.boardStop : state.alightStop;
  const pick = (s: number | undefined) => {
    if (which === "board") state.boardStop = s;
    else state.alightStop = s;
    plan();
  };
  const seen = new Set<string>();
  const stops = end
    ? router
        .stopsNear(end.ll, 3500)
        .sort((a, b) => a.crow - b.crow)
        .filter((x) => {
          const k = net.stops[x.stop].n.d ?? String(x.stop);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, 30)
    : [];
  return h(
    "div",
    { class: "pick-stop" },
    header(which === "board" ? t("pickBoardTitle") : t("pickAlightTitle"), end ? t(which === "board" ? "nearStart" : "nearEnd", nm(end.label)) : null),
    h(
      "ul",
      { class: "list" },
      h(
        "li",
        null,
        h(
          "button",
          { class: "row", "aria-current": chosen === undefined ? "true" : undefined, onclick: () => pick(undefined) },
          h("span", { class: "row-icon accent" }, icon.check()),
          h("span", { class: "row-main" }, h("span", null, t("letAppChoose"))),
        ),
      ),
      stops.map((x) =>
        h(
          "li",
          null,
          h(
            "button",
            { class: "row", "aria-current": chosen === x.stop ? "true" : undefined, onclick: () => pick(x.stop) },
            h("span", { class: "row-icon" }, icon.stop()),
            h("span", { class: "row-main" }, h("span", null, nm(net.stops[x.stop].n))),
            h("span", { class: "walk-min" }, icon.walk(), fmtMinutes((x.crow * DETOUR) / WALK_SPEED)),
            linesAt(x.stop, 3),
          ),
        ),
      ),
    ),
  );
}
