import { t, type Key } from "../i18n.ts";
import { h, icon } from "../ui/dom.ts";
import { appVersion } from "../app/state.ts";
import { flash } from "../app/chrome.ts";
import { overlayClosed, overlayOpened } from "../app/nav.ts";
import { MAX_TEXT, REPORT_KINDS, report, type ReportKind } from "../reports.ts";

const LABELS: Record<ReportKind, Key> = { missed: "reportMissed", moved: "reportMoved", route: "reportRoute", other: "reportOther" };

/**
 * "Signaler une erreur": a small sheet over the screen, about a line (`l`, its ref) or a stop (`s`, its
 * id). Four choices, an optional sentence, Send. No account; kept on the phone until it can go.
 */
export function openReport(about: { l: string } | { s: string }, what: string) {
  let kind: ReportKind | undefined;
  const send = h("button", { class: "btn btn-primary", type: "submit", disabled: true, "aria-describedby": "report-pick" }, t("reportSend"));
  const pick = h("p", { id: "report-pick", class: "report-pick" }, t("reportPickFirst"));
  const text = h("textarea", { id: "report-text", class: "report-text", maxLength: MAX_TEXT, rows: 3, dir: "auto", placeholder: t("reportHint") });
  const choice = (k: ReportKind) =>
    h(
      "label",
      { class: "report-choice" },
      h("input", {
        type: "radio",
        name: "report-kind",
        value: k,
        onchange: () => {
          kind = k;
          send.disabled = false;
          pick.hidden = true;
        },
      }),
      h("span", null, t(LABELS[k])),
    );
  const dialog = h(
    "dialog",
    { class: "report", "aria-labelledby": "report-title" },
    h("span", { class: "sheet-handle", "aria-hidden": "true" }),
    h(
      "div",
      { class: "view-head" },
      h("button", { class: "icon-btn", type: "button", "aria-label": t("close"), onclick: () => dialog.close() }, icon.back()),
      h("div", { class: "view-title" }, h("h2", { id: "report-title", tabindex: "-1" }, t("reportError")), h("p", { class: "muted report-about" }, "s" in about ? icon.stop() : null, h("span", null, "s" in about ? t("reportStop", `\u2068${what}\u2069`) : what))),
    ),
    h(
      "form",
      {
        class: "report-form",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (!kind) return;
          void report({ ...about, k: kind, t: text.value, av: appVersion });
          dialog.close();
          flash(t("reportThanks"), 4000);
        },
      },
      h("fieldset", null, h("legend", { class: "label" }, t("reportWhat")), h("div", { class: "report-choices" }, REPORT_KINDS.map(choice))),
      h("label", { class: "label", for: "report-text" }, t("reportText")),
      text,
      send,
      pick,
      h("p", { class: "fine" }, t("reportAnon")),
    ),
  );
  // Closed any way (✕, Escape, Back, sent): gone, and its step off the history.
  dialog.addEventListener("close", () => {
    dialog.remove();
    overlayClosed();
  });
  document.body.append(dialog);
  dialog.showModal();
  // Open on the title, not with a focus ring on the close button: the first thing read is what this is.
  (dialog.querySelector("#report-title") as HTMLElement | null)?.focus();
  overlayOpened(() => dialog.close());
}
