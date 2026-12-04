import type { MetadataRoute } from "next";

/** Installable customer app (Android, desktop; iOS uses the apple-touch metadata of the layout). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Le Palme Pub · Pub e pizzeria",
    short_name: "Le Palme Pub",
    description: "Le Palme Pub: pub e pizzeria.",
    start_url: "/app?source=pwa",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    // White behind the app icon on the Android launch screen, like the icon itself.
    background_color: "#ffffff",
    theme_color: "#f6f1ea",
    lang: "it",
    dir: "ltr",
    categories: ["food", "shopping"],
    prefer_related_applications: false,
    icons: [
      { src: "/icons/app-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/app-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/app-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      {
        name: "Menu",
        short_name: "Menu",
        url: "/menu",
        icons: [{ src: "/icons/app-192.png", sizes: "192x192" }],
      },
      {
        name: "I miei ordini",
        short_name: "Ordini",
        url: "/account/ordini",
        icons: [{ src: "/icons/app-192.png", sizes: "192x192" }],
      },
      {
        name: "Offerte",
        short_name: "Offerte",
        url: "/offerte",
        icons: [{ src: "/icons/app-192.png", sizes: "192x192" }],
      },
    ],
  };
}
