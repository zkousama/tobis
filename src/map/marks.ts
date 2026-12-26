// The map's marks, as elements: the start and destination, a label, a line's badge, the boarding stop.
import { badgeFill } from "../ui/colour.ts";
import { STOP_GLYPH, TRAMBUS } from "../ui/dom.ts";

export function pin(kind: "origin" | "dest", label?: string) {
  const el = document.createElement("div");
  el.className = `pin pin-${kind}`;
  if (label) el.title = label;
  // The destination is a pin whose point sits on the spot (the marker is anchored at its bottom).
  // The start: the same punched round mark as in the fields, outlined so it reads on any map.
  if (kind === "origin")
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="var(--surface)" stroke="var(--origin)" stroke-width="4.5"/></svg>';
  if (kind === "dest")
    el.innerHTML = '<svg viewBox="0 0 24 30" aria-hidden="true"><path d="M12 29s9-9.2 9-16.5A9 9 0 0 0 3 12.5C3 19.8 12 29 12 29z" fill="var(--dest)" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12.5" r="3.6" fill="#fff"/></svg>';
  // The destination says what it is, on Results and on the trip alike.
  if (kind === "dest" && label) {
    const tag = document.createElement("span");
    tag.className = "pin-label";
    tag.textContent = label;
    el.append(tag);
  }
  return el;
}
/**
 * The one label on the map: a rounded tag with a short tail onto its spot. Strong (dark) for the one thing
 * that matters on the screen, plain (white) for names, quiet for what not to do. It may carry line badges.
 */
export function chip(kind: "strong" | "plain" | "quiet", title: string, o: { badges?: { ref: string; colour: string }[]; sub?: string | Node; tag?: "div" | "button" } = {}) {
  const el = document.createElement(o.tag ?? "div");
  el.className = `map-chip map-chip-${kind}`;
  const body = document.createElement("span");
  body.className = "map-chip-body";
  const top = document.createElement("span");
  top.className = "map-chip-top";
  const b = document.createElement("strong");
  b.textContent = title;
  top.append(b);
  for (const x of o.badges ?? []) top.append(lineChip(x.ref, x.colour));
  body.append(top);
  if (o.sub) {
    const u = document.createElement("span");
    u.className = "map-chip-sub";
    u.append(o.sub);
    body.append(u);
  }
  el.append(body);
  return el;
}
/** A line's badge on the map: its number on its colour, the Trambus as its glyph. */
function lineChip(ref: string, colour: string) {
  const f = badgeFill(colour);
  const b = document.createElement("b");
  b.className = "map-line";
  b.style.setProperty("--c", f.bg);
  b.style.setProperty("--t", f.text);
  if (ref === "Trambus" || ref === "BHNS") {
    b.innerHTML = `<span class="icon icon-trambus" aria-hidden="true">${TRAMBUS}</span>`;
    b.setAttribute("role", "img");
    b.setAttribute("aria-label", "Trambus");
  } else b.textContent = ref;
  return b;
}
/** The boarding stop: a 32px circle in the line's colour, a white ring, a white bus. */
export function boardPin(colour: string) {
  const el = document.createElement("div");
  el.className = "board-pin";
  el.style.setProperty("--c", badgeFill(colour).bg);
  el.innerHTML = STOP_GLYPH;
  return el;
}
export function badge(text: string, colour: string, kind: "board" | "alight") {
  // Where you get on: the line's own badge over the stop. Where you get off, or a stop's page: its name.
  const el = kind === "board" ? chip("plain", "", { badges: [{ ref: text, colour }] }) : chip("plain", text);
  el.classList.add("stop-badge", `stop-badge-${kind}`);
  el.title = text;
  return el;
}
