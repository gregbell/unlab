// The runtime's public surface. Workers, kernels, the switch and the terminal
// renderer are reachable only through an Engine; vm.ts, fabric.ts and the
// worker protocol are not exported.

export { NotRun } from "./block.ts";
export { sweepDisks } from "./disk-stores.ts";
export type { Engine, EngineDeps, ExecOutcome, ExecPort, RuntimeStore } from "./engine.ts";
export { createEngine, ExecRefused } from "./engine.ts";
export type { MacEntry, PortCounters } from "./fabric.ts";
export type { DistroManifest } from "./image.ts";
export type { LinkTarget } from "./machine-link.ts";
export type { MarkSource, VisibleMark } from "./mark-store.ts";
export type { RuntimeOptions } from "./runtime.ts";
export { createRuntime } from "./runtime.ts";
export type { LineMark, Screen, ScreenIo, Screens } from "./screens.ts";
export type { ShellEvent, ShellPhase } from "./shell-tracker.ts";
export type { RuntimeReads } from "./switchboard.ts";
export { startTailcat } from "./tailcat.ts";
export { reclaimTemporaryDisks, reserveTemporaryDisks } from "./temporary-disks.ts";
export { BODY_PADDING, ROW_HEIGHT_PX } from "./theme.ts";
