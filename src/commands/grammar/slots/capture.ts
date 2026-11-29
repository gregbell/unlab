import { type LabState, machineList, nicsOf, PORTS, portName, selectNames } from "../../../model/index.ts";
import { compileFilter, FILTER_PROTOCOLS, nicName, PORT_WORD } from "../../../net/index.ts";
import type { Suggestion } from "../../types.ts";
import { type Rest, text } from "../core.ts";
import { machineSuggestion } from "./machines.ts";
import { plugDetail, portDetail, portsTaken } from "./network.ts";

/** The parts of one machine or switch that is typed as far as its colon, or else whatever can be named. */
function filterTerms(typed: string, lab: LabState): readonly Suggestion[] {
	if (typed.startsWith(`${PORT_WORD}:`)) {
		return PORTS.map((port) => ({ insert: `${PORT_WORD}:${port}`, label: `${PORT_WORD}:${port}` }));
	}
	const on = lab.switches.find((name) => typed.startsWith(`${name}:`));
	if (on) {
		return PORTS.map((port) => {
			const insert = portName({ switch: on, port });
			return { insert, label: insert, detail: portDetail(lab, on, port) };
		});
	}
	return [
		...machineList(lab).flatMap((m) => {
			const nics = nicsOf(lab, m.name);
			const inParts = nics.length > 1 || typed.startsWith(`${m.name}:`);
			return [
				machineSuggestion(m),
				...(inParts ? nics : []).map(({ nic }): Suggestion => {
					const label = `${m.name}:${nicName(nic)}`;
					return { insert: label, label, detail: plugDetail(lab, m, nic), hue: m.hue };
				}),
			];
		}),
		...(lab.switches.length === 1 ? [] : lab.switches).map((name) => ({
			insert: name,
			label: name,
			detail: portsTaken(lab, name),
		})),
		...FILTER_PROTOCOLS.map((name) => ({ insert: name, label: name })),
	];
}

/** Which captured frames to show. */
export function frameFilter(): Rest {
	return {
		...text(
			"filter",
			"Terms that all match, with or between alternatives: protocol, machine, NIC (node2:eth1), IP, MAC, switch (lan), cable (lan:3), port:N. Empty is all.",
		),
		check(text, { lab, verb }) {
			const names = selectNames(lab);
			const compiled = compileFilter(text, names);
			if (compiled.ok) return null;
			const { message, start, token } = compiled.error;
			const colon = token.indexOf(":");
			const named = filterTerms("", lab).map(({ insert }) => insert);
			const words = colon < 0 ? named : named.map((name) => name + token.slice(colon));
			// A fix that is refused in its turn would offer this line back.
			const fits = (word: string) =>
				compileFilter(text.slice(0, start) + word + text.slice(start + token.length), names).ok;
			const instead = words.filter(fits);
			return { message: message.replace(/^Capture /, `${verb} `), start, instead };
		},
		suggest: (typed, { lab }) => filterTerms(typed, lab),
	};
}
