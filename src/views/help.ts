import { t } from "../i18n.ts";
import { h, icon } from "../ui/dom.ts";
import { net } from "../app/state.ts";
import { pasteFromClipboard } from "../app/plan.ts";
import { cardNote, header } from "./common.ts";
import { installBlock } from "./settings.ts";

// Names of buttons, in bold wherever the help names them, in every language.
const UI_NAMES = ["« Coller un lien Google Maps »", "« Où allez-vous ? »", "« Copier le lien »", "« Partager »", "« Tobis »", "Paste a Google Maps link", "Copy link", "Where to?", "Share", "كولي لينك ديال Google Maps", "فين غادي؟", "Copier le lien", "Partager"];
/** A button's name with its French label in brackets, «نسخ الرابط» (Copier le lien), on one line. */
function rich(text: string): Node[] {
  const out: Node[] = [];
  const pair = /«[^»]{1,24}»[ \u00a0]*\([^)]{1,24}\)/g;
  let last = 0;
  for (const m of text.matchAll(pair)) {
    out.push(...bold(text.slice(last, m.index)), h("span", { class: "ui-label" }, ...bold(m[0])));
    last = m.index + m[0].length;
  }
  out.push(...bold(text.slice(last)));
  return out;
}
function bold(text: string): Node[] {
  const out: Node[] = [];
  let rest = text;
  for (;;) {
    let at = -1, hit = "";
    // Matched with no-break spaces read as spaces (the label holds together, the name is still found).
    const plain = rest.replace(/\u00a0/g, " ");
    for (const n of UI_NAMES) {
      const i = plain.indexOf(n);
      if (i >= 0 && (at < 0 || i < at || (i === at && n.length > hit.length))) [at, hit] = [i, n];
    }
    if (at < 0) break;
    if (at) out.push(document.createTextNode(rest.slice(0, at)));
    out.push(h("strong", null, h("bdi", null, rest.slice(at, at + hit.length))));
    rest = rest.slice(at + hit.length);
  }
  if (rest) out.push(document.createTextNode(rest));
  return out;
}

/** What the app does, what it doesn't, and how to get round the gaps. */
export function helpBody(section?: string) {
  const sec = (id: string, title: string, ...body: Node[]) => h("section", { class: "help-section", id: `help-${id}` }, h("h3", { class: "step-title" }, title), ...body);
  const list = (keys: Parameters<typeof t>[0][], cls = "help-list") => h("ul", { class: cls }, keys.map((k) => h("li", null, ...rich(t(k)))));
  const el = h(
    "div",
    { class: "help" },
    header(t("help")),
    // The one thing people come here for, first, as a card.
    h(
      "div",
      { class: "help-card" },
      sec(
        "find",
        t("helpFindTitle"),
        h("ol", { class: "help-steps" }, (["helpFind1", "helpFind2", "helpFind3", "helpFind4"] as const).map((k) => h("li", null, ...rich(t(k))))),
        h("p", { class: "tl-note" }, icon.info(), h("span", null, t("helpFindNote"))),
        h("button", { class: "btn btn-secondary help-action", onclick: () => pasteFromClipboard("to") }, icon.link(), t("pasteLink")),
      ),
    ),
    sec("what", t("helpWhatTitle"), list(["helpWhat1", "helpWhat2", "helpWhat3", "helpWhat4"])),
    sec("cant", t("helpCantTitle"), list(["helpCant1", "helpCant2", "helpCant3", "helpCant4"], "help-list help-cant")),
    ...net.lines
      .filter((l) => l.fare?.kind === "flat" && l.fare.firstCard)
      .map((l) => {
        const f = l.fare as { normal: number; firstCard: number };
        const box = h("div", null);
        const fill = () => box.replaceChildren(cardNote(l.ref, f.firstCard, f.normal, fill));
        fill();
        return sec("card", t("helpCardTitle"), box);
      }),
    sec("install", t("helpInstallTitle"), installBlock()),
    sec("offline", t("helpOfflineTitle"), h("p", null, t("helpOffline"))),
    sec("location", t("helpLocTitle"), h("p", null, t("helpLoc")), h("p", null, t("helpCount"))),
  );
  if (section) queueMicrotask(() => el.querySelector(`#help-${section}`)?.scrollIntoView({ block: "start" }));
  return el;
}
