// Which system the interface speaks of: the one it runs on, and in the browser preview Windows, or with `?mac` a Mac.
// The pages ask `SYSTEM` for words and for what there is to offer, never which system it is.
import { macos } from "./macos.ts";
import { windows } from "./windows.ts";
import type { Platform } from "./windows.ts";

const onUrl = new URLSearchParams(globalThis.location?.search).has("mac"); // no location in node, where the checks run
/** For the preview's made-up devices, and the updater a Mac doesn't have yet. */
export const MAC = "__TAURI_INTERNALS__" in globalThis ? navigator.userAgent.includes("Mac") : onUrl;

export const SYSTEM: Platform = MAC ? macos : windows;
export const OS = SYSTEM.name;
export const PC = SYSTEM.pc;
