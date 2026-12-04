import fs from "node:fs/promises";
import path from "node:path";
import { formatEuro } from "@lepalme/domain";
import { ImageResponse } from "next/og";
import { getProductBySlug } from "@/server/services/catalog";

export const alt = "Piatto del menu Le Palme Pub";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Social preview: dish photo, name, price and the Le Palme Pub name. */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await getProductBySlug(slug);
  let photo: string | null = null;
  if (found?.product.image) {
    // OG renderers cannot decode WebP: convert the bundled photo to JPEG.
    const sharp = (await import("sharp")).default;
    const file = path.join(process.cwd(), "public", found.product.image.url);
    const jpeg = await sharp(await fs.readFile(file))
      .resize(700, 630, { fit: "cover" })
      .jpeg({ quality: 82 })
      .toBuffer();
    photo = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  }
  return new ImageResponse(
    <div style={{ display: "flex", width: "100%", height: "100%", background: "#0e0d0c", color: "white" }}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: 520,
          padding: 56,
        }}
      >
        <div style={{ fontSize: 34, fontWeight: 900, letterSpacing: -0.5 }}>LE PALME PUB</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 50, fontWeight: 800, lineHeight: 1.08, letterSpacing: -1 }}>
            {found?.product.name ?? "Le Palme Pub"}
          </div>
          {found ? (
            <div style={{ marginTop: 18, fontSize: 34, fontWeight: 700, color: "#ee5446" }}>
              {formatEuro(found.product.priceCents)}
            </div>
          ) : null}
        </div>
        <div style={{ fontSize: 22, color: "#b8b0a6" }}>Pub · Pizzeria</div>
      </div>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- rendered by ImageResponse, not the browser
        <img src={photo} width={680} height={630} alt="" style={{ objectFit: "cover" }} />
      ) : null}
    </div>,
    size,
  );
}
