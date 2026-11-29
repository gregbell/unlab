import { html } from "lit";
import type { MachineName, PortCable, PortView } from "../../model/index.ts";
import type { DesktopActions } from "./actions.ts";
import { icon } from "./icons.ts";
import type { Device } from "./topology.ts";

/** Where a cable in a port goes: `lan port 8`. */
export const farEnd = ({ to }: PortCable) => `${to.switch} port ${to.port}`;
/** How many of the ports something is in. */
export const taken = (ports: readonly PortView[]) => ports.filter((p) => p.state !== "empty").length;

export const terminalButton = (name: MachineName, desk: DesktopActions) =>
	html`<button type="button" class="dt-primary dt-terminal-icon" aria-label=${`Open terminal for ${name}`} title=${`Open terminal for ${name}`} @click=${() => desk.terminal(name)}>${icon("console")}</button>`;

/** More actions, with `open` while the device's actions are open from it. */
export const actionsButton = (device: Device, open: boolean, desk: DesktopActions) =>
	html`<button type="button" class="dt-primary dt-terminal-icon" data-device-actions=${device.name} aria-label=${`More actions for ${device.name}`} title="More actions" aria-haspopup="menu" aria-expanded=${open} @click=${(e: Event) => desk.deviceMenu(e, device)}>${icon("more")}</button>`;
