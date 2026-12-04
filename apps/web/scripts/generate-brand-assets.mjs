#!/usr/bin/env node
/**
 * Generates the Le Palme Pub brand assets from the restaurant's logo: PWA icons, favicon,
 * notification badge, the logo masks used by the interface, e-mail logos and iOS splash screens.
 *
 * Sources: scripts/brand/logo-{full,wordmark,palms}.png. They are black ink on transparent, cut
 * from the logo the restaurant supplied (the full logo with "GESTIONALE", the logo without it,
 * and the two palms alone).
 *
 *   node scripts/generate-brand-assets.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = (rel) => path.join(web, rel);
const master = (name) => path.join(web, "scripts/brand", `logo-${name}.png`);
for (const dir of ["public/icons", "public/splash", "public/brand"]) fs.mkdirSync(out(dir), { recursive: true });

const INK = "#0e0d0c";

/** The logo resized to fit `width`×`height`, in black (as drawn) or white. */
async function logo(name, { width, height = width, white = false }) {
  let img = sharp(master(name)).resize({ width: Math.round(width), height: Math.round(height), fit: "inside" });
  if (white) img = img.negate({ alpha: false });
  return img.png().toBuffer();
}

/** A square with the logo centred, `inner` of the side wide. */
async function square(size, name, { inner, radius = 0, bg = "#ffffff", white = false }) {
  const back = bg
    ? `<rect width="${size}" height="${size}" rx="${size * radius}" fill="${bg}"/>`
    : "";
  const base = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${back}</svg>`,
  );
  const art = await logo(name, { width: size * inner, white });
  return sharp(base).composite([{ input: art, gravity: "center" }]).png().toBuffer();
}

function write(rel, data) {
  fs.writeFileSync(out(rel), data);
  console.log("wrote", rel);
}

/** ICO with embedded PNG images (read by every current browser). */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((p) => p.data)]);
}

// App icons: the logo on white, as the restaurant designed it. The OS rounds the corners of the
// full-bleed ones; the maskable ones keep the logo inside the central safe circle.
write("public/icons/app-192.png", await square(192, "full", { inner: 0.86, radius: 0.22 }));
write("public/icons/app-512.png", await square(512, "full", { inner: 0.86, radius: 0.22 }));
write("public/icons/app-maskable-192.png", await square(192, "full", { inner: 0.7 }));
write("public/icons/app-maskable-512.png", await square(512, "full", { inner: 0.7 }));
write("src/app/apple-icon.png", await square(180, "full", { inner: 0.86 }));

// Small sizes: the text would not read, so the palms alone.
write("src/app/icon.png", await square(96, "palms", { inner: 0.72, radius: 0.22 }));
write(
  "src/app/favicon.ico",
  ico(
    await Promise.all(
      [16, 32, 48].map(async (size) => ({
        size,
        data: await square(size, "palms", { inner: size === 16 ? 0.9 : 0.8, radius: 0.22 }),
      })),
    ),
  ),
);
// Android notification badge: white silhouette on transparent.
write("public/icons/badge-96.png", await square(96, "palms", { inner: 0.84, bg: null, white: true }));

// Masks for the interface (components/brand/logo.tsx paints them in the text colour).
write("public/brand/logo.png", await logo("full", { width: 800 }));
write("public/brand/logo-wordmark.png", await logo("wordmark", { width: 720 }));
write("public/brand/logo-palms.png", await logo("palms", { width: 256, height: 256 }));

// E-mail header logo (shown at 118×46 on the dark header; the dark variant for light headers).
write("public/brand/email-logo-white.png", await logo("wordmark", { width: 236, height: 92, white: true }));
write("public/brand/email-logo.png", await logo("wordmark", { width: 236, height: 92 }));

// iOS splash screens (the sizes listed in src/app/layout.tsx): the white logo on the dark
// background of the app's manifest.
for (const [w, h] of [
  [1320, 2868],
  [1290, 2796],
  [1206, 2622],
  [1179, 2556],
  [1170, 2532],
  [1125, 2436],
  [828, 1792],
  [750, 1334],
]) {
  const art = await logo("full", { width: w * 0.62, white: true });
  const splash = await sharp({ create: { width: w, height: h, channels: 4, background: INK } })
    .composite([{ input: art, gravity: "center" }])
    .png()
    .toBuffer();
  write(`public/splash/splash-${w}x${h}.png`, splash);
}

for (const name of ["full", "wordmark", "palms"]) {
  const { width, height } = await sharp(master(name)).metadata();
  console.log(`logo-${name}: ${width}×${height} (aspect ${(width / height).toFixed(3)})`);
}
