import { describe, expect, it } from "vitest";
import { type KernelReport, kernelFailures, parseReport } from "./check-kernel.ts";

const VERSION = "0.2.0-261124-c08e977";

function report(now: { gzipBytes: number; bootMs: number }, previous: KernelReport["previous"]): KernelReport {
	return { version: VERSION, commit: "c08e97791caedb084f9e78b7a5baec73d641a9ec", unlab: now, previous };
}

const kernel1 = { name: "kernel-1", gzipBytes: 4_000_000, bootMs: 200 };

describe("kernelFailures", () => {
	it("passes a kernel with no release before it", () => {
		expect(kernelFailures(report({ gzipBytes: 9_000_000, bootMs: 900 }, null), VERSION, false)).toEqual([]);
	});

	it("passes growth under both limits", () => {
		expect(kernelFailures(report({ gzipBytes: 4_100_000, bootMs: 210 }, kernel1), VERSION, false)).toEqual([]);
	});

	it("passes growth of exactly 500,000 bytes gzipped and 10% boot time", () => {
		expect(kernelFailures(report({ gzipBytes: 4_500_000, bootMs: 220 }, kernel1), VERSION, false)).toEqual([]);
	});

	it("fails one byte over the gzipped budget, naming the growth and the label", () => {
		const [failure, ...rest] = kernelFailures(report({ gzipBytes: 4_500_001, bootMs: 200 }, kernel1), VERSION, false);
		expect(rest).toEqual([]);
		expect(failure).toContain("500,001 bytes gzipped beside kernel-1");
		expect(failure).toContain('"kernel budget signed off"');
	});

	it("fails boot time grown past 10%, naming both times", () => {
		const [failure, ...rest] = kernelFailures(report({ gzipBytes: 4_000_000, bootMs: 221 }, kernel1), VERSION, false);
		expect(rest).toEqual([]);
		expect(failure).toContain("10.5%");
		expect(failure).toContain("from 200 ms to 221 ms");
	});

	it("passes a kernel over both limits once signed off", () => {
		expect(kernelFailures(report({ gzipBytes: 5_000_000, bootMs: 300 }, kernel1), VERSION, true)).toEqual([]);
	});

	it("passes a smaller, faster kernel", () => {
		expect(kernelFailures(report({ gzipBytes: 3_000_000, bootMs: 100 }, kernel1), VERSION, false)).toEqual([]);
	});

	it("fails a kernel built from another unkernel version, even when signed off", () => {
		const failures = kernelFailures(report(kernel1, null), "0.3.0-261201-abc1234", true);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain(VERSION);
		expect(failures[0]).toContain("0.3.0-261201-abc1234");
	});

	it("fails a kernel built from another commit than its version names", () => {
		const r = { ...report(kernel1, null), commit: "fc2380654015a8b7c0d1e2f3a4b5c6d7e8f90123" };
		const failures = kernelFailures(r, VERSION, false);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("fc2380654015");
		expect(failures[0]).toContain("c08e977");
	});
});

describe("parseReport", () => {
	it("reads kernel-1's report, which has no release before it", () => {
		const json = {
			version: VERSION,
			commit: "c08e97791caedb084f9e78b7a5baec73d641a9ec",
			unlab: {
				file: "unlab-kernel.wasm",
				bytes: 11440861,
				gzipBytes: 4432208,
				sha256: "4cb2",
				banner: "#1",
				bootMs: 291,
			},
			upstream: {
				file: "unkernel.wasm",
				bytes: 11440861,
				gzipBytes: 4432207,
				sha256: "b11c",
				banner: "#1",
				bootMs: 204,
			},
			identical: false,
			cpus: 2,
		};
		expect(parseReport(json)).toEqual({
			version: VERSION,
			commit: "c08e97791caedb084f9e78b7a5baec73d641a9ec",
			unlab: { gzipBytes: 4432208, bootMs: 291 },
			previous: null,
		});
	});

	it("refuses a report without the kernel's boot time", () => {
		expect(() => parseReport({ version: VERSION, commit: "c08e977", unlab: { gzipBytes: 1 }, previous: null })).toThrow(
			"bootMs",
		);
	});
});
