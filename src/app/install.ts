import { current, render } from "./state.ts";
import { go } from "./nav.ts";
import { isIos, standalone } from "../device.ts";

// ---------- installing the app (it's a PWA) ----------
export interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
export let installEvent: InstallPrompt | undefined;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installEvent = e as InstallPrompt;
  if (["home", "about", "help"].includes(current().name)) render();
});
addEventListener("appinstalled", () => {
  installEvent = undefined;
  render();
});
export async function install() {
  if (!installEvent) return go({ name: "help", section: "install" });
  await installEvent.prompt();
  await installEvent.userChoice.catch(() => undefined);
  installEvent = undefined;
  render();
}
export const canInstall = () => !standalone() && (!!installEvent || isIos);
