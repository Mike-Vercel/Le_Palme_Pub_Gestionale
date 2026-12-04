import type { MetadataRoute } from "next";

/** Staff-only back office: nothing to index. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
