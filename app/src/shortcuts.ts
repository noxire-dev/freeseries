// Global shortcuts: which keys can be one, and what a key press in Settings means. Written the way the Rust side reads
// them ("Ctrl+Shift+F9"), which is also how they are shown.

export type HotkeyAction = "next-sound" | "previous-sound" | "bypass";
/** Null: that action has no shortcut. */
export type Shortcuts = Record<HotkeyAction, string | null>;

/** Ctrl+Shift on purpose: Ctrl+Alt is AltGr on most European layouts, and plain F-keys belong to the game. */
export const DEFAULT_SHORTCUTS: Shortcuts = { "next-sound": "Ctrl+Shift+F10", "previous-sound": "Ctrl+Shift+F9", bypass: "Ctrl+Shift+F11" };

/** `alone`: with one channel, which isn't called Game. */
export const ACTIONS: { action: HotkeyAction; label: string; alone: string }[] = [
  { action: "next-sound", label: "Next Game preset", alone: "Next preset" },
  { action: "previous-sound", label: "Previous Game preset", alone: "Previous preset" },
  { action: "bypass", label: "EQ on / off", alone: "EQ on / off" },
];

/** What a key event has that matters here. `keyCode` and not `code`: it is the key Windows registers, on any layout. */
export type KeyPress = Pick<KeyboardEvent, "keyCode" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

const NAMED: Record<number, string> = { 33: "PageUp", 34: "PageDown", 35: "End", 36: "Home", 37: "Left", 38: "Up", 39: "Right", 40: "Down", 45: "Insert", 46: "Delete" };
const MODIFIER_KEYS = [16, 17, 18, 91, 92];

const keyName = (code: number) =>
  code >= 112 && code <= 135 ? `F${code - 111}` : (code >= 65 && code <= 90) || (code >= 48 && code <= 57) ? String.fromCharCode(code) : (NAMED[code] ?? null);

/**
 * What was pressed: the keys to use, the modifiers held so far, or why it can't be a shortcut. A shortcut is taken from
 * every app on the PC, so nothing that types, copies or closes a window is let through.
 */
export function readPress(e: KeyPress): { keys: string } | { held: string } | { problem: string } {
  const held = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean).join("+");
  if (MODIFIER_KEYS.includes(e.keyCode)) return { held };
  const name = keyName(e.keyCode);
  if (!name || e.metaKey) return { problem: "That key can't be used" };
  const functionKey = /^F\d/.test(name);
  if (functionKey ? !held && Number(name.slice(1)) <= 12 : !held) return { problem: "Hold Ctrl+Shift with it" };
  if (held === "Alt" && name === "F4") return { problem: "Alt+F4 closes windows" };
  if (!functionKey && e.ctrlKey && e.altKey) return { problem: "Ctrl+Alt types characters" };
  if (!functionKey && !(e.shiftKey && (e.ctrlKey || e.altKey))) return { problem: "Hold Ctrl+Shift with it" };
  return { keys: held ? `${held}+${name}` : name };
}

/** Keys as `readPress` writes them, for a settings file someone may have edited. */
export const isShortcut = (keys: unknown): boolean => {
  if (typeof keys !== "string") return false;
  const parts = keys.split("+");
  const name = parts.pop();
  const code = Array.from({ length: 136 }, (_, i) => i).find((i) => keyName(i) === name);
  if (code === undefined) return false;
  const read = readPress({ keyCode: code, ctrlKey: parts.includes("Ctrl"), altKey: parts.includes("Alt"), shiftKey: parts.includes("Shift"), metaKey: false });
  return "keys" in read && read.keys === keys;
};
