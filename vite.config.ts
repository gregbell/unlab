import { defineConfig, type Plugin } from "vite";

/**
 * Cross-origin isolation. A single-CPU machine does not need it, but it is
 * what would let a kernel built with CONFIG_SMP start its other CPUs on
 * shared memory, and every asset here is same-origin, so it costs nothing.
 */
const COI_HEADERS = {
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
};

/**
 * Origin trial tokens, one per browser and origin, so WebMCP works on the
 * deployed site without the flag. None in the environment, none in the page.
 */
function originTrials(): Plugin {
	const tokens = (process.env.UNLAB_ORIGIN_TRIAL_TOKENS ?? "").split(/[\s,]+/).filter(Boolean);
	return {
		name: "unlab-origin-trials",
		transformIndexHtml: () =>
			tokens.map((content) => ({
				tag: "meta",
				attrs: { "http-equiv": "origin-trial", content },
				injectTo: "head",
			})),
	};
}

/**
 * GitHub Pages has no single-page fallback, but it serves /notebook from
 * notebook.html and /notebook/ from notebook/index.html. The Notebook is the
 * same page, routed by its path.
 */
function notebookPage(): Plugin {
	return {
		name: "unlab-notebook-page",
		apply: "build",
		enforce: "post",
		generateBundle(_, bundle) {
			const index = bundle["index.html"];
			if (index?.type !== "asset") throw new Error("The build has no index.html to serve as notebook.html.");
			for (const fileName of ["notebook.html", "notebook/index.html"])
				this.emitFile({ type: "asset", fileName, source: index.source });
		},
	};
}

export default defineConfig({
	plugins: [originTrials(), notebookPage()],
	// Each machine runs in its own ES module worker.
	worker: { format: "es" },
	// unkernel locates its kernel with new URL("unkernel.wasm", import.meta.url).
	// Pre-bundling rewrites that and the kernel goes missing, so leave it alone.
	optimizeDeps: { exclude: ["unkernel"] },
	server: { headers: COI_HEADERS },
	preview: { headers: COI_HEADERS },
	build: { target: "esnext" },
});
