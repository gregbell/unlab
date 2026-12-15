// What the composition root takes of the interface. Importing it loads the
// styles and defines the app's elements, before anything else is bound.
import "./styles/index.css";
import "./app/app.ts";

export { download } from "./base/download.ts";
export type { AppServices, TerminalHost } from "./services.ts";
export { createShareService } from "./share-ssh/service.ts";

export const exerciseReader = () => import("./exercise/index.ts");

export type { CellId, KeyedCell, NotebookDocument } from "./notebook/document.ts";
export { button, el, menu } from "./notebook/dom.ts";
export type { Draft } from "./notebook/draft.ts";
export type { Attendant } from "./notebook/execute.ts";
export type {
	LabEvents,
	LabId,
	NotebookLab,
	NotebookServices,
	ShellRequest,
} from "./notebook/lab.ts";
export type { Execution, LinesOutcome, Settling, ShellOutcome } from "./notebook/outcome.ts";
export type { RunRecord } from "./notebook/results.ts";
export type { ReviewRequest } from "./notebook/review.ts";
export type { Cell } from "./notebook/source.ts";
export type { VerifyReport } from "./notebook/verify.ts";
export const notebookEditor = () => import("./notebook/index.ts");
