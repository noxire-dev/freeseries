// Windows spatial sound: what the formats are called, and why switching one can fail.

export const OFF = "off";
/** A device's format, `OFF` or a GUID, and the ones it can be switched to. */
export interface Spatial {
  format: string;
  available: string[];
}

const NAMES: Record<string, string> = {
  [OFF]: "Off",
  "{B53D940C-B846-4831-9F76-D102B9B725A0}": "Windows Sonic",
  "{1459AC38-3875-49BF-BB59-0FE80F4D395D}": "Atmos Headphones",
  "{4C81E564-C8EF-4AD9-9F2C-9EF995533790}": "Atmos Speakers",
  "{A289735D-FA3E-4E35-9D7D-B6F896ACB2E7}": "Atmos Home Theater",
  "{4444ACB0-8DC0-4C2C-A0D8-2C76DB470F86}": "DTS Headphone:X",
  "{ADAFD3C6-AC4C-404A-836A-9615E9060564}": "DTS:X Ultra",
  "{10201B4A-3322-4967-BF40-2CAA9BAFCA44}": "DTS:X Home Theater",
};

export const spatialName = (format: string) => NAMES[format] ?? "Another format";
/** On its own in a menu "Off" says nothing about what is off. */
export const spatialLabel = (format: string) => (format === OFF ? "Spatial off" : spatialName(format));
/** The format an agent means: by name, in any case. */
export const spatialByName = (name: string, available: string[]) => [OFF, ...available].find((f) => spatialName(f).toLowerCase() === name.toLowerCase());

/** What a device can't have because its app isn't there. Windows Sonic is always there. */
export const spatialMissing = (available: string[]) =>
  [
    { like: "Atmos", text: "Atmos needs Dolby Access" },
    { like: "DTS", text: "DTS needs DTS Sound Unbound" },
  ].flatMap(({ like, text }) => (available.some((f) => spatialName(f).startsWith(like)) ? [] : [text]));

/** `why` is a word from spatial.rs, or Windows' own message. */
export function spatialError(format: string, why: string): string {
  const app = spatialName(format).startsWith("DTS") ? "DTS Sound Unbound" : "Dolby Access";
  if (why === "license") return `Windows didn't switch to ${spatialName(format)}: it isn't licensed for this device. Open ${app} to see why.`;
  if (why === "unsupported") return `This device can't do ${spatialName(format)}.`;
  if (why === "denied") return `Windows didn't let FreeSeries switch spatial sound. Do it in Windows' Sound settings instead.`;
  return `Windows couldn't switch spatial sound (${why}).`;
}
