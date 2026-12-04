import { describe, expect, it } from "vitest";
import { siteOrigins } from "./env";

describe("site addresses", () => {
  it("lists APP_URL first, then its aliases", () => {
    expect(
      siteOrigins({
        APP_URL: "https://lepalme.impatto.agency",
        APP_ALIASES: " https://le-palme-pub.vercel.app/ , not a url,https://lepalme.impatto.agency",
      }),
    ).toEqual(["https://lepalme.impatto.agency", "https://le-palme-pub.vercel.app"]);
    expect(siteOrigins({ APP_URL: "http://localhost:3000", APP_ALIASES: undefined })).toEqual([
      "http://localhost:3000",
    ]);
  });
});
