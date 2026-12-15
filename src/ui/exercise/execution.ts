import { grantApproval } from "../../commands/approval.ts";
import {
	boot,
	type CommandDeps,
	cable,
	checkpoint,
	createRegistry,
	forget,
	isLineError,
	link,
	mkswitch,
	type ParsedLine,
	parseLine,
	plug,
	poweroff,
	type Registry,
	type Result,
	type RunContext,
	reboot,
	restore,
	rm,
	rmswitch,
	type SpawnData,
	type SwitchData,
	spawn,
	tokenize,
	uncable,
	unplug,
} from "../../commands/index.ts";
import { createStore, type LabState, type MachineName, parseMachineName } from "../../model/index.ts";

import { type ExerciseCheck, firstMissingLine } from "./format.ts";

const topologyVerbs = [
	spawn,
	mkswitch,
	plug,
	unplug,
	cable,
	uncable,
	rm,
	rmswitch,
	link,
	boot,
	checkpoint,
	forget,
	poweroff,
	reboot,
	restore,
];

type Success = Exclude<Result, { kind: "failed" }>;
type Ask = (question: string) => boolean;

/** Keep the approval token inside the confirmation surface. */
export async function runConfirmed(parsed: ParsedLine, state: LabState, context: RunContext, ask: Ask) {
	if (!parsed.danger) return parsed.run(context);
	const asked = parsed.confirm(state);
	if (isLineError(asked)) throw new Error(asked.message);
	if (!ask(`${asked.question}\n\n${asked.detail}`)) throw new Error("Cancelled.");
	return parsed.run({ ...context, approval: grantApproval(parsed.line, asked) });
}

async function runLine(
	registry: Registry,
	state: LabState,
	line: string,
	signal: AbortSignal,
	ask: Ask,
): Promise<Success> {
	signal.throwIfAborted();
	const parsed = parseLine(registry, line, state);
	if (isLineError(parsed)) throw new Error(parsed.message);
	const context = { source: "button", signal, waitForCompletion: true } as const;
	const result = await runConfirmed(parsed, state, context, ask);
	if (result.kind === "failed") throw new Error(result.error.message);
	if (result.kind === "report") {
		for (const block of result.blocks) {
			const { status } = block;
			if (status.kind === "exit" && status.code !== 0)
				throw new Error(`${block.machine}: exit ${status.code}. ${block.lastLine}`);
			if (status.kind === "skipped") throw new Error(`${block.machine}: ${status.reason}`);
			if (status.kind === "unknown") throw new Error(`${block.machine}: unknown exit status.`);
		}
	}
	return result;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function eachLine(code: string, run: (line: string, verb: string) => Promise<void>): Promise<void> {
	const lines = code.split(/\r?\n/);
	for (const [index, line] of lines.entries()) {
		const first = tokenize(line).tokens[0];
		if (!first) continue;
		try {
			await run(line, first.text);
		} catch (error) {
			throw new Error(`Line ${index + 1} (${line}): ${message(error)}`);
		}
	}
}

async function preflight(code: string, deps: CommandDeps, signal: AbortSignal): Promise<void> {
	const initial = deps.state();
	const existing = new Set<string>([...initial.rail, ...initial.switches]);
	const store = createStore(initial, (effect) => {
		if (effect.type === "vm/boot")
			store.dispatchRuntime({ type: "vm/ready", machine: effect.machine, attempt: effect.attempt, bootMs: 0 });
		if (effect.type === "checkpoint/save") {
			const { machine, attempt, to } = effect.copy;
			store.dispatchRuntime({ type: "checkpoint/saved", machine, attempt, set: to, bytes: 0 });
		}
		if (effect.type === "checkpoint/restore") {
			const { machine, attempt, to } = effect.copy;
			store.dispatchRuntime({ type: "checkpoint/restored", machine, attempt, set: to, at: deps.now() });
		}
		if (effect.type === "vm/stop")
			store.dispatchRuntime({
				type: "vm/stopped",
				machine: effect.machine,
				attempt: effect.attempt,
				clean: true,
				at: deps.now(),
			});
	});
	const projection = createRegistry(
		{ ...deps, state: () => store.state, dispatch: store.dispatchCommand, until: store.until },
		topologyVerbs,
	);
	await eachLine(code, async (line, verb) => {
		if (!projection.find(verb)) return;
		const result = await runLine(projection, store.state, line, signal, () => true);
		const created =
			verb === "spawn"
				? (result.data as SpawnData).names
				: verb === "mkswitch"
					? [(result.data as SwitchData).name]
					: [];
		const conflict = created.find((name) => existing.has(name));
		if (conflict) throw new Error(`The lab already has ${conflict}.`);
	});
}

function report(result: Success): string {
	if (result.kind === "visible") return result.text;
	return [
		result.header,
		...(result.rows ?? []).flatMap((row) => [row.term, row.text]),
		...result.blocks.flatMap(({ machine, status, lastLine }) => {
			const label =
				status.kind === "state" ? status.text : status.kind === "exit" ? `exit ${status.code}` : status.kind;
			return [`${machine} ${label}`, lastLine];
		}),
	].join("\n");
}

type CheckShell = (
	machine: MachineName,
	code: string,
	signal: AbortSignal,
) => Promise<{ exitCode: number | null; output: string }>;

export function createExerciseExecution(deps: CommandDeps, registry: Registry, shell: CheckShell) {
	const ask: Ask = (question) => window.confirm(question);
	return {
		async runBlock(kind: "setup" | "teardown", code: string, signal = new AbortController().signal): Promise<void> {
			if (kind === "setup") await preflight(code, deps, signal);
			await eachLine(code, async (line) => {
				await runLine(registry, deps.state(), line, signal, ask);
			});
		},

		async runCheck(
			check: ExerciseCheck,
			cancel = new AbortController().signal,
		): Promise<{ passed: boolean; detail?: string }> {
			const timeout = AbortSignal.timeout(10_000);
			const signal = AbortSignal.any([cancel, timeout]);
			try {
				let output = "";
				if (check.command?.kind === "sh") {
					const machine = parseMachineName(check.command.machine);
					if (!machine) throw new Error(`Unknown machine ${check.command.machine}.`);
					const result = await shell(machine, check.command.code, signal);
					if (result.exitCode !== 0)
						return {
							passed: false,
							detail: result.exitCode === null ? "Shell ended without an exit code." : `Exit code ${result.exitCode}.`,
						};
					output = result.output;
				} else if (check.command?.kind === "lab") {
					const reports: string[] = [];
					await eachLine(check.command.code, async (line) => {
						reports.push(report(await runLine(registry, deps.state(), line, signal, ask)));
					});
					output = reports.join("\n");
				}
				signal.throwIfAborted();
				const missing = check.expect === undefined ? undefined : firstMissingLine(output, check.expect);
				return missing === undefined ? { passed: true } : { passed: false, detail: `Missing line: ${missing}` };
			} catch (error) {
				return { passed: false, detail: timeout.aborted ? "Timed out after 10 seconds." : message(error) };
			}
		},
	};
}
