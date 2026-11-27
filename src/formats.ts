import { extname } from "node:path";

import tinify from "tinify";

const { Format } = tinify;

/**
 * Single source of truth for image formats. Adding a format is one row here.
 *
 * The media types come from the tinify client, so a format it doesn't know
 * can't be added. `convertTarget` marks what --convert offers: PNG is a valid
 * input but isn't offered as a convert target (the API accepts it; flip the
 * flag to expose it).
 */
const FORMATS = {
  png: { mime: Format.PNG, extensions: [".png"], convertTarget: false, label: "PNG" },
  jpeg: { mime: Format.JPEG, extensions: [".jpg", ".jpeg"], convertTarget: true, label: "JPEG" },
  webp: { mime: Format.WEBP, extensions: [".webp"], convertTarget: true, label: "WebP" },
  avif: { mime: Format.AVIF, extensions: [".avif"], convertTarget: true, label: "AVIF" },
  jxl: { mime: Format.JXL, extensions: [".jxl"], convertTarget: true, label: "JPEG XL" },
} as const;

type FormatName = keyof typeof FORMATS;
type ConvertTarget = {
  [K in FormatName]: (typeof FORMATS)[K]["convertTarget"] extends true ? K : never;
}[FormatName];

/** `best` asks the API for whichever supported format comes out smallest. */
export type ConvertFormat = "best" | ConvertTarget;

const CONVERT_TARGETS = (Object.keys(FORMATS) as FormatName[]).filter(
  (name): name is ConvertTarget => FORMATS[name].convertTarget,
);

export const CONVERT_FORMATS: readonly ConvertFormat[] = ["best", ...CONVERT_TARGETS];

const EXTENSION_MIMES = new Map<string, string>(
  Object.values(FORMATS).flatMap((f) => f.extensions.map((ext) => [ext, f.mime] as const)),
);

export function isSupportedImage(filePath: string): boolean {
  return EXTENSION_MIMES.has(extname(filePath).toLowerCase());
}

export function mimeForFile(filePath: string): string {
  return EXTENSION_MIMES.get(extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

export function isConvertFormat(value: string): value is ConvertFormat {
  return (CONVERT_FORMATS as readonly string[]).includes(value);
}

/** The media type sent to the API's convert operation. */
export function convertMime(format: ConvertFormat) {
  return format === "best" ? Format.ANY : FORMATS[format].mime;
}

/** Rendered into --help, so the format list can never drift from the code. */
export const CONVERT_HELP = [
  "  best   Smallest format (auto-detected)",
  ...CONVERT_TARGETS.map((name) => `  ${name.padEnd(6)} ${FORMATS[name].label}`),
].join("\n");
