import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

export type Layer = "streams" | "net" | "model" | "capture" | "commands" | "agent" | "link" | "runtime" | "ui";

interface Rule {
	/** Layers whose index.ts this layer may import values from. */
	readonly values: readonly Layer[];
	/** Layers this layer may import only with `import type`. */
	readonly types: readonly Layer[];
}

const ALL: readonly Layer[] = ["streams", "net", "model", "capture", "commands", "agent", "link", "runtime", "ui"];

/** The layers, and the two modules outside them that are checked as one: the CLI and the composition root. */
type Module = Layer | "cli" | "main";

export const LAYERS: Readonly<Record<Module, Rule>> = {
	streams: { values: [], types: [] },
	net: { values: [], types: [] },
	model: { values: ["net"], types: [] },
	capture: { values: ["net", "model"], types: [] },
	commands: { values: ["net", "model"], types: [] },
	agent: { values: ["net", "model", "capture", "commands"], types: [] },
	link: { values: ["streams", "net", "model", "commands"], types: [] },
	runtime: { values: ["streams", "net", "model", "capture"], types: ["commands"] },
	ui: { values: ["net", "model", "commands"], types: ["capture"] },
	// The CLI is bundled for Node.js, so of the lab it has only the protocol they speak.
	cli: { values: ["streams"], types: [] },
	main: { values: ALL, types: [] },
};

/** The files of src outside every layer, each with the module it is checked as. Any other file outside them is an error. */
const ROOT_FILES: Readonly<Record<string, Module | "unchecked">> = {
	"src/main.ts": "main",
	"src/notebook-lab.ts": "main",
	// Declarations only.
	"src/env.d.ts": "unchecked",
	// Runs the adapter's lab on the Notebook's cell runner, which the ui index does not export.
	"src/notebook.browser.test.ts": "unchecked",
};

/** Deep imports allowed across layers, each with the reason it exists. */
const NAMED_EXCEPTIONS: ReadonlyArray<{ from: string; to: string }> = [
	// Only interfaces that confirm a destructive command may grant its approval.
	{ from: "src/ui/exercise/execution.ts", to: "src/commands/approval.ts" },
	{ from: "src/ui/command-bar/", to: "src/commands/approval.ts" },
	{ from: "src/ui/notebook/execute.ts", to: "src/commands/approval.ts" },
	{ from: "src/agent/", to: "src/commands/approval.ts" },
	{ from: "src/link/", to: "src/commands/approval.ts" },
];

export interface SourceFile {
	/** Repo-relative, forward slashes: `src/ui/rail/row.ts`. */
	readonly path: string;
	readonly text: string;
}

export interface Violation {
	readonly file: string;
	readonly specifier: string;
	readonly reason: string;
}

const IMPORT = /^\s*(import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function layerOf(path: string): Layer | null {
	const dir = /^src\/([^/]+)\//.exec(path)?.[1];
	return dir !== undefined && (ALL as readonly string[]).includes(dir) ? (dir as Layer) : null;
}

function moduleOf(path: string): Module | "unchecked" | null {
	if (Object.hasOwn(ROOT_FILES, path)) return ROOT_FILES[path];
	if (path.startsWith("cli/src/")) return "cli";
	return layerOf(path);
}

/** Each relative import of a file, and whether it takes only types. */
function importsOf(text: string): { specifier: string; typeOnly: boolean }[] {
	const found = [...text.matchAll(IMPORT)].map((m) => ({ specifier: m[3] ?? "", typeOnly: m[2] !== undefined }));
	for (const m of text.matchAll(DYNAMIC)) found.push({ specifier: m[1] ?? "", typeOnly: false });
	return found.filter(({ specifier }) => specifier.startsWith("."));
}

export function checkImports(files: readonly SourceFile[]): Violation[] {
	const out: Violation[] = [];
	for (const file of files) {
		const from = moduleOf(file.path);
		if (from === "unchecked") continue;
		if (!from) {
			out.push({ file: file.path, specifier: "", reason: "in no layer: move it into one, or name it in ROOT_FILES" });
			continue;
		}
		const isTest = file.path.endsWith(".test.ts");
		for (const { specifier, typeOnly } of importsOf(file.text)) {
			const target = normalize(join(dirname(file.path), specifier)).replaceAll("\\", "/");
			const to = layerOf(target);
			if (!to || to === from) continue;
			if (NAMED_EXCEPTIONS.some((e) => file.path.startsWith(e.from) && target === e.to)) continue;
			const rule = LAYERS[from];
			const allowed = rule.values.includes(to) || (typeOnly && rule.types.includes(to)) || isTest;
			if (!allowed) {
				out.push({ file: file.path, specifier, reason: `${from} may not import ${to}` });
				continue;
			}
			if (target !== `src/${to}/index.ts`) {
				out.push({ file: file.path, specifier, reason: `import ${to} through src/${to}/index.ts` });
			}
		}
	}
	return out;
}

function listTs(root: string, dir: string): string[] {
	return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
		const path = `${dir}/${e.name}`;
		if (e.isDirectory()) return listTs(root, path);
		return e.name.endsWith(".ts") ? [path] : [];
	});
}

if (import.meta.main) {
	const root = join(dirname(new URL(import.meta.url).pathname), "..");
	const files = ["src", "cli/src"]
		.flatMap((dir) => listTs(root, dir))
		.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
	const violations = checkImports(files);
	for (const v of violations) console.error(`${v.file}: ${v.specifier && `"${v.specifier}" `}(${v.reason})`);
	if (violations.length) {
		console.error(
			`${violations.length} import boundary violation(s). The rules are LAYERS in scripts/check-imports.ts.`,
		);
		process.exit(1);
	}
	console.log(`import boundaries hold across ${files.length} files (${relative(process.cwd(), root) || "."})`);
}
