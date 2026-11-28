// Check the pinned unLAB kernel (see kernel.ts) against its release's
// report.json. It fails when the kernel was built from another upstream
// unkernel than the package.json pins, and, unless KERNEL_BUDGET_SIGNED_OFF is
// "true", when it grows past the budget beside the release before it.
//
//   node scripts/check-kernel.ts
//
// It imports only Node and this repository, so CI runs it without npm ci.
// .github/workflows/kernel-budget.yml runs it on every pull request.

import { readFileSync } from "node:fs";
import { KERNEL } from "./kernel.ts";

export const BUDGET = { gzipBytes: 500_000, bootPercent: 10 };
export const SIGN_OFF_LABEL = "kernel budget signed off";

export interface Measured {
	gzipBytes: number;
	bootMs: number;
}

/** What the check reads from a release's report.json. */
export interface KernelReport {
	version: string;
	commit: string;
	unlab: Measured;
	previous: (Measured & { name: string }) | null;
}

export interface Growth {
	gzipBytes: number;
	bootPercent: number;
}

export function growth(now: Measured, before: Measured): Growth {
	return {
		gzipBytes: now.gzipBytes - before.gzipBytes,
		bootPercent: Math.round(((now.bootMs - before.bootMs) / before.bootMs) * 1000) / 10,
	};
}

/** A sentence for each limit that `now` exceeds beside `before`. */
export function overBudget(now: Measured, before: Measured & { name: string }): string[] {
	const n = (x: number) => x.toLocaleString("en-US");
	const g = growth(now, before);
	const over: string[] = [];
	if (g.gzipBytes > BUDGET.gzipBytes)
		over.push(
			`It adds ${n(g.gzipBytes)} bytes gzipped beside ${before.name}, more than the budget of ${n(BUDGET.gzipBytes)}.`,
		);
	if ((now.bootMs - before.bootMs) * 100 > BUDGET.bootPercent * before.bootMs)
		over.push(
			`Its boot time grows ${g.bootPercent.toFixed(1)}% beside ${before.name}, from ${n(before.bootMs)} ms to ${n(now.bootMs)} ms, more than the budget of ${BUDGET.bootPercent}%.`,
		);
	return over;
}

export function kernelFailures(report: KernelReport, unkernel: string, signedOff: boolean): string[] {
	const failures: string[] = [];
	const hash = unkernel.slice(unkernel.lastIndexOf("-") + 1);
	if (report.version !== unkernel)
		failures.push(
			`It was built from unkernel ${report.version}, and package.json pins unkernel ${unkernel}: change the two in one pull request.`,
		);
	else if (!report.commit.startsWith(hash))
		failures.push(
			`It was built from upstream commit ${report.commit}, and package.json's unkernel ${unkernel} names commit ${hash}.`,
		);
	if (report.previous && !signedOff) {
		const over = overBudget(report.unlab, report.previous);
		if (over.length)
			failures.push(
				`${over.join(" ")} To sign it off, someone with write access adds the label "${SIGN_OFF_LABEL}" to the pull request.`,
			);
	}
	return failures;
}

function object(x: unknown, what: string): Record<string, unknown> {
	if (typeof x !== "object" || x === null || Array.isArray(x)) throw new Error(`${what} is not an object`);
	return x as Record<string, unknown>;
}

function field<T extends "string" | "number">(o: Record<string, unknown>, key: string, type: T, what: string) {
	const x = o[key];
	if (typeof x !== type) throw new Error(`${what}.${key} is not a ${type}`);
	return x as T extends "string" ? string : number;
}

const measured = (o: Record<string, unknown>, what: string): Measured => ({
	gzipBytes: field(o, "gzipBytes", "number", what),
	bootMs: field(o, "bootMs", "number", what),
});

export function parseReport(json: unknown): KernelReport {
	const r = object(json, "report.json");
	const unlab = object(r.unlab, "report.json unlab");
	const previous = r.previous == null ? null : object(r.previous, "report.json previous");
	return {
		version: field(r, "version", "string", "report.json"),
		commit: field(r, "commit", "string", "report.json"),
		unlab: measured(unlab, "report.json unlab"),
		previous: previous && {
			name: field(previous, "name", "string", "report.json previous"),
			...measured(previous, "report.json previous"),
		},
	};
}

async function main(): Promise<number> {
	const pkg = object(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")), "package.json");
	const unkernel = field(object(pkg.dependencies, "package.json dependencies"), "unkernel", "string", "package.json");
	const url = `${KERNEL.release}report.json`;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`);
	const report = parseReport(await res.json());
	const signedOff = process.env.KERNEL_BUDGET_SIGNED_OFF === "true";

	const failures = kernelFailures(report, unkernel, signedOff);
	for (const f of failures) console.error(`${KERNEL.name}: ${f}`);
	if (failures.length) return 1;

	console.log(`${KERNEL.name} was built from unkernel ${report.version} at ${report.commit}, as package.json pins.`);
	if (!report.previous) console.log(`${KERNEL.name} has no release before it.`);
	else {
		const g = growth(report.unlab, report.previous);
		const over = overBudget(report.unlab, report.previous);
		const sign = (x: number) => (x < 0 ? "" : "+");
		console.log(
			`Beside ${report.previous.name}: ${sign(g.gzipBytes)}${g.gzipBytes.toLocaleString("en-US")} bytes gzipped, ${sign(g.bootPercent)}${g.bootPercent.toFixed(1)}% boot time, ${over.length ? "over the budget and signed off" : "within the budget"}.`,
		);
	}
	return 0;
}

if (import.meta.main) process.exit(await main());
