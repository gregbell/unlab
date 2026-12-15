import type { HueNo } from "../../model/index.ts";

/** The identity hue of the machine with this name, or null while the lab has no such machine. */
export type HueOf = (name: string) => HueNo | null;

/** The color of an identity hue. Each appearance of the page defines the eight. */
export function hueStyle(hue: HueNo | null): string | null {
	return hue === null ? null : `var(--hue-${hue})`;
}
