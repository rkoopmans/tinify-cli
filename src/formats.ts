import { extname } from "node:path";

/**
 * Single source of truth for image formats. Adding a format is one row here.
 *
 * `convertTarget` marks what the API's convert operation accepts. PNG is a
 * valid input but is not offered as a convert target (the API accepts it;
 * we don't advertise it — flip the flag to expose it).
 */
const FORMATS = [
  { name: "png", mime: "image/png", extensions: [".png"], convertTarget: false, label: "PNG" },
  {
    name: "jpeg",
    mime: "image/jpeg",
    extensions: [".jpg", ".jpeg"],
    convertTarget: true,
    label: "JPEG",
  },
  { name: "webp", mime: "image/webp", extensions: [".webp"], convertTarget: true, label: "WebP" },
  { name: "avif", mime: "image/avif", extensions: [".avif"], convertTarget: true, label: "AVIF" },
  { name: "jxl", mime: "image/jxl", extensions: [".jxl"], convertTarget: true, label: "JPEG XL" },
] as const;

type ConvertibleFormat = Extract<(typeof FORMATS)[number], { convertTarget: true }>;

/** `best` asks the API for whichever supported format comes out smallest. */
export type ConvertFormat = "best" | ConvertibleFormat["name"];

const EXTENSION_MIMES = new Map<string, string>(
  FORMATS.flatMap((f) => f.extensions.map((ext) => [ext, f.mime] as [string, string])),
);

export function isSupportedImage(filePath: string): boolean {
  return EXTENSION_MIMES.has(extname(filePath).toLowerCase());
}

export function mimeForFile(filePath: string): string {
  return EXTENSION_MIMES.get(extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

export const CONVERT_FORMATS: readonly ConvertFormat[] = [
  "best",
  ...FORMATS.filter((f) => f.convertTarget).map((f) => f.name as ConvertibleFormat["name"]),
];

export function isConvertFormat(value: string): value is ConvertFormat {
  return (CONVERT_FORMATS as readonly string[]).includes(value);
}

/** The media type sent to the API's convert operation. */
export function convertMime(format: ConvertFormat): string {
  if (format === "best") return "*/*";
  return `image/${format}`;
}

/** Rendered into --help, so the format list can never drift from the code. */
export const CONVERT_HELP = [
  "  best   Smallest format (auto-detected)",
  ...FORMATS.filter((f) => f.convertTarget).map((f) => `  ${f.name.padEnd(6)} ${f.label}`),
].join("\n");
