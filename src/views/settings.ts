import { getLang, LANGS, setLang, t, type Lang, sep } from "../i18n.ts";
import { h, icon } from "../ui/dom.ts";
import { getTheme, setTheme, type Theme } from "../theme.ts";
import { fmtDH, hasCard, setHasCard } from "../fares.ts";
import { appVersion, bmap, mapMB, net, noMap, offlineMB, render } from "../app/state.ts";
import { flash, offline } from "../app/chrome.ts";
import { saveMap } from "../mapsave.ts";
import { toggleCounted } from "../opens.ts";
import { install, installEvent } from "../app/install.ts";
import { isIos, standalone } from "../device.ts";
import { go } from "../app/nav.ts";
import { replan, skipBrt } from "../app/plan.ts";
import { header, reportUrl, segmented, settingToggle } from "./common.ts";
import { flush, setSharing, sharing } from "../triptimes.ts";

export function installBlock() {
  if (standalone()) return h("p", { class: "notice" }, icon.check(), " ", t("installed"));
  return h(
    "div",
    { class: "install-steps" },
    installEvent ? h("button", { class: "btn btn-primary", onclick: install }, icon.download(), t("installNow")) : h("p", null, isIos ? t("helpInstallIos") : t("helpInstallAndroid")),
    offlineMB ? h("small", { class: "muted" }, t("offlineSize", offlineMB)) : null,
  );
}

/** What's saved for when there's no signal: all of it, on its way, or the map still to save (or to finish). */
function offlineBlock() {
  if (!offline.total) return h("p", { class: "fine" }, t("helpOffline"));
  if (offline.done < offline.total || offline.map === "saving") return h("p", { class: "fine" }, `${t("downloading")} · ${Math.floor((offline.done / offline.total) * 100)} %`);
  if (offline.map === "no" && !noMap)
    return h(
      "div",
      { class: "install-steps" },
      h("button", { class: "btn btn-primary", onclick: () => saveMap(true) }, icon.download(), [t("saveMapCard"), mapMB ? t("megabytes", mapMB) : ""].filter(Boolean).join(" · ")),
      h("small", { class: "muted" }, t("saveMapNote")),
    );
  return h("div", { class: "setting-list" }, h("div", { class: "setting-row setting-state" }, icon.check(), h("span", { class: "setting-label" }, t("offlineReady"))));
}

export function trambusSettings(): Node[] {
  const brt = net.lines.find((l) => l.brt);
  if (!brt) return [];
  const f = brt.fare?.kind === "flat" ? brt.fare : undefined;
  return [
    h("h3", { class: "section-title label" }, t("brt")),
    h(
      "div",
      { class: "setting-list" },
      f?.firstCard ? settingToggle(t("haveCardSetting"), () => hasCard(brt.ref), () => setHasCard(brt.ref, !hasCard(brt.ref))) : null,
      // Said as what it does when on: suggesting the Trambus, on unless the rider turns it off.
      settingToggle(
        t("suggestBrt"),
        () => !skipBrt(),
        () => {
          try {
            localStorage.setItem("skipBrt", skipBrt() ? "0" : "1");
          } catch {}
          replan();
        },
      ),
    ),
    f?.firstCard ? h("p", { class: "fine" }, t("cardFirst", fmtDH(f.firstCard + f.normal), fmtDH(f.normal))) : null,
  ].filter(Boolean) as Node[];
}

export function aboutBody() {
  return h(
    "div",
    { class: "about" },
    header(t("settings")),
    h("h3", { class: "section-title label" }, t("language")),
    segmented(
      LANGS.map((l) => ({ id: l.id, label: l.label, lang: l.id === "ar" ? "ar-MA" : l.id })),
      getLang(),
      (id) => {
        setLang(id as Lang);
        bmap?.setLang(id);
        render();
      },
    ),
    h("h3", { class: "section-title label" }, t("appearance")),
    segmented<Theme>(
      [
        { id: "auto", label: t("themeAuto") },
        { id: "light", label: t("themeLight") },
        { id: "dark", label: t("themeDark") },
      ],
      getTheme(),
      (id) => {
        setTheme(id);
        render();
      },
    ),
    ...trambusSettings(),
    h("h3", { class: "section-title label" }, t("shareTimesTitle")),
    h(
      "div",
      { class: "setting-list" },
      settingToggle(t("shareTimes"), sharing, () => {
        setSharing(!sharing());
        void flush();
      }),
    ),
    h("p", { class: "fine" }, t("shareTimesNote")),
    h("h3", { class: "section-title label" }, t("helpOfflineTitle")),
    offlineBlock(),
    h("h3", { class: "section-title label" }, t("helpInstallTitle")),
    installBlock(),
    h("button", { class: "cta", onclick: () => go({ name: "help" }) }, h("span", { class: "plus" }, "?"), t("helpLink")),
    h("p", { class: "fine" }, [t("dataAlsa"), t("dataAmalway")].join(sep())),
    h(
      "p",
      { class: "fine" },
      h("a", { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener" }, "© OpenStreetMap contributors"),
      " · ",
      h("a", { href: "https://docs.overturemaps.org/attribution/", target: "_blank", rel: "noopener" }, "Overture Maps Foundation"),
      " · ",
      h("a", { href: "https://protomaps.com", target: "_blank", rel: "noopener" }, "Protomaps"),
    ),
    h("p", { class: "report-elsewhere" }, icon.flag(), h("span", null, `${t("reportFromApp")} `, h("a", { href: reportUrl(), target: "_blank", rel: "noopener" }, t("reportOnGithub")), ".")),
    h(
      "a",
      { class: "gh-link", href: "https://github.com/zkousama/tobis", target: "_blank", rel: "noopener" },
      icon.github(),
      h("span", null, t("sourceCode")),
    ),
    appVersion ? h("p", { class: "fine", onclick: countTaps }, t("version", appVersion)) : null,
  );
}

/** 5 quick taps on the version line: this phone leaves the daily count, or comes back to it. */
let taps: number[] = [];
function countTaps() {
  const now = Date.now();
  taps = [...taps.filter((x) => now - x < 3000), now];
  if (taps.length < 5) return;
  taps = [];
  flash(t(toggleCounted() ? "countedAgain" : "notCounted"), 3000);
}
