#!/usr/bin/env node
/**
 * Generates the provisional Le Palme Pub brand assets (palm on green, name in white): PWA icons,
 * favicon, notification badge, e-mail logo and iOS splash screens.
 * Replace with the real logo once the restaurant supplies it.
 *
 *   node scripts/generate-brand-assets.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = (rel) => path.join(web, rel);
fs.mkdirSync(out("public/icons"), { recursive: true });
fs.mkdirSync(out("public/splash"), { recursive: true });

const GREEN = "#0f5132";
const INK = "#0e0d0c";

/** lucide "tree-palm" (ISC), stroked on a 24×24 grid. */
const PALM = (stroke) =>
  `<g fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
  `<path d="M13 8c0-2.76-2.46-5-5.5-5S2 5.24 2 8h2l1-1 1 1h4"/>` +
  `<path d="M13 7.14A5.82 5.82 0 0 1 16.5 6c3.04 0 5.5 2.24 5.5 5h-3l-1-1-1 1h-3"/>` +
  `<path d="M5.89 9.71c-2.15 2.15-2.3 5.47-.35 7.43l4.24-4.25.7-.7.71-.71 2.12-2.12c-1.95-1.96-5.27-1.8-7.42.35"/>` +
  `<path d="M11 15.5c.5 2.5-.17 4.5-1 6.5h4c2-5.5-.5-12-1-14"/></g>`;

const FONT = "Arial Black, Arial, Helvetica, sans-serif";

/** Square icon: background (rounded or full bleed) and the palm scaled to `inner` of the side. */
function iconSvg(size, { radius = 0.22, inner = 0.62, bg = GREEN, stroke = "#ffffff" } = {}) {
  const s = (size * inner) / 24;
  const off = (size - 24 * s) / 2;
  const back = bg ? `<rect width="${size}" height="${size}" rx="${size * radius}" fill="${bg}"/>` : "";
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${back}` +
      `<g transform="translate(${off} ${off + s * 0.4}) scale(${s})">${PALM(stroke)}</g></svg>`,
  );
}

/** iOS launch screen: palm, name and tagline centred on the dark background. */
function splashSvg(w, h) {
  const unit = w / 1179;
  const palm = 150 * unit;
  const s = palm / 24;
  const top = h / 2 - 150 * unit;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<rect width="${w}" height="${h}" fill="${INK}"/>` +
      `<g transform="translate(${(w - palm) / 2} ${top}) scale(${s})">${PALM("#34d399")}</g>` +
      `<text x="${w / 2}" y="${top + palm + 110 * unit}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${88 * unit}" fill="#ffffff">LE PALME PUB</text>` +
      `<text x="${w / 2}" y="${top + palm + 175 * unit}" text-anchor="middle" font-family="${FONT}" font-size="${32 * unit}" letter-spacing="${8 * unit}" fill="#ffffff" fill-opacity="0.6">PUB · PIZZERIA</text>` +
      `</svg>`,
  );
}

async function png(svg, rel) {
  await sharp(svg).png().toFile(out(rel));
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

await png(iconSvg(96), "src/app/icon.png");
await png(iconSvg(180, { radius: 0 }), "src/app/apple-icon.png");
await png(iconSvg(192), "public/icons/app-192.png");
await png(iconSvg(512), "public/icons/app-512.png");
await png(iconSvg(192, { radius: 0, inner: 0.5 }), "public/icons/app-maskable-192.png");
await png(iconSvg(512, { radius: 0, inner: 0.5 }), "public/icons/app-maskable-512.png");
// Android notification badge: white silhouette on transparent.
await png(iconSvg(96, { bg: null, inner: 0.84 }), "public/icons/badge-96.png");

const favicon = await Promise.all(
  [16, 32, 48].map(async (size) => ({ size, data: await sharp(iconSvg(size)).png().toBuffer() })),
);
fs.writeFileSync(out("src/app/favicon.ico"), ico(favicon));
console.log("wrote src/app/favicon.ico");

// E-mail header logo (360×43), dark and white variants.
for (const [rel, color] of [
  ["public/brand/email-logo.png", "#141210"],
  ["public/brand/email-logo-white.png", "#ffffff"],
]) {
  await png(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="43" viewBox="0 0 360 43">` +
        `<g transform="translate(2 3.5) scale(1.5)">${PALM(color)}</g>` +
        `<text x="50" y="32" font-family="${FONT}" font-weight="900" font-size="28" letter-spacing="1" fill="${color}">LE PALME PUB</text></svg>`,
    ),
    rel,
  );
}

// iOS splash screens: the sizes listed in src/app/layout.tsx.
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
  await png(splashSvg(w, h), `public/splash/splash-${w}x${h}.png`);
}
