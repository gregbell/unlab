// What the composition root takes of the interface. Importing it loads the
// styles and defines the app's elements, before anything else is bound.
import "./styles/index.css";
import "./app/app.ts";

export { download } from "./base/download.ts";
export type { AppServices, TerminalHost } from "./services.ts";
export { createShareService } from "./share-ssh/service.ts";

export const exerciseReader = () => import("./exercise/index.ts");

export type { LabEvents, LabId, NotebookLab, NotebookServices, ShellRequest } from "./notebook/lab.ts";
export type { ShellOutcome } from "./notebook/outcome.ts";
export const notebookPage = () => import("./notebook/index.ts");
