// Which system the UI speaks of: the one it runs on, and in the browser preview Windows, or with `?mac` a Mac.

const onUrl = new URLSearchParams(globalThis.location?.search).has("mac"); // no location in node, where the checks run
export const MAC = "__TAURI_INTERNALS__" in globalThis ? navigator.userAgent.includes("Mac") : onUrl;

export const OS = MAC ? "macOS" : "Windows";
export const PC = MAC ? "Mac" : "PC";
