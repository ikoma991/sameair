import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

const root = process.cwd();
const sourcePath = path.join(root, "src/app/icon.svg");
const iconsDir = path.join(root, "public/icons");

const source = await readFile(sourcePath, "utf8");

if (!source.includes('rx="14"') || !source.includes("<path")) {
  throw new Error(
    `Unexpected icon source at ${sourcePath}: expected the rounded rect and mark path.`,
  );
}

/**
 * Full-bleed variant for surfaces that apply their own mask (Android
 * adaptive icons, iOS home screen). The rounded corners come off and the
 * mark shrinks into the safe zone.
 */
function fullBleed(scale) {
  return source
    .replace('rx="14"', 'rx="0"')
    .replace(
      "<path",
      `<g transform="translate(32 32) scale(${scale}) translate(-32 -32)"><path`,
    )
    .replace("</svg>", "</g>\n</svg>");
}

await mkdir(iconsDir, { recursive: true });

const rounded = source;
const maskable = fullBleed(0.76);
const apple = fullBleed(0.86);

await sharp(Buffer.from(rounded))
  .resize(192, 192)
  .png()
  .toFile(path.join(iconsDir, "icon-192.png"));

await sharp(Buffer.from(rounded))
  .resize(512, 512)
  .png()
  .toFile(path.join(iconsDir, "icon-512.png"));

await sharp(Buffer.from(maskable))
  .resize(512, 512)
  .png()
  .toFile(path.join(iconsDir, "icon-maskable-512.png"));

await sharp(Buffer.from(apple))
  .resize(180, 180)
  .png()
  .toFile(path.join(root, "src/app/apple-icon.png"));

console.log("Generated icon-192, icon-512, icon-maskable-512, apple-icon.");
