import type { Result } from "../../commands/index.ts";
import type { Machine, MachineName, SwitchName } from "../../model/index.ts";
import type { Device } from "./topology.ts";
import type { UtilityKind } from "./windows.ts";

/** What the lab menu and Rack manager's Add menu open: a utility window, an equipment window, a note, or a submenu. */
export type Launch = UtilityKind | "rack" | "topology" | "console" | "capture" | "note";

/** A button that pings a machine's ready peers from its terminal. */
export interface Ping {
	readonly label: string;
	readonly disabled: boolean;
	run(): void;
}

/** What the desktop's menus and the contents of its windows may ask of the desktop. */
export interface DesktopActions {
	/** Opens the machine's Configuration window or the switch's Switch details window. */
	inspect(device: Device): void;
	/** Brings the machine's terminal to the front, or with `extra` opens another shell in a new window. */
	terminal(machine: MachineName, extra?: boolean): void;
	capture(on: SwitchName): void;
	/** Opens Patch cable from a NIC such as `node1:eth0`, to a port such as `switch0:3`, or both. */
	patch(source?: string, destination?: string): void;
	launch(action: Launch): void;
	/** Runs the line as a button. A failure says why in a toast and comes back as null. */
	run(line: string): Promise<Result | null>;
	ping(machine: Machine): Ping;
	/** Opens the device's actions under its More actions button, or closes them when they are open there. */
	deviceMenu(event: Event, device: Device): void;
	/** Opens or closes Rack manager's Add menu. */
	toggleAdd(): void;
}
