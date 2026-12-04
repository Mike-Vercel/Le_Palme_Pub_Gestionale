/**
 * Separate installable app for the restaurant: "Installa app" from any back-office page installs
 * "Le Palme Gestionale", which opens straight on the dashboard (the customer app opens the menu).
 */
export function GET() {
  return Response.json(
    {
      name: "Le Palme Gestionale",
      short_name: "Gestionale",
      description: "Cucina, ordini, menu, stampanti e impostazioni di Le Palme Pub.",
      id: "/admin",
      start_url: "/admin",
      // Whole site: the sign-in page and "Vai al sito" stay inside the app window.
      scope: "/",
      display: "standalone",
      background_color: "#0e0d0c",
      theme_color: "#0e0d0c",
      lang: "it",
      icons: [
        { src: "/icons/app-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/app-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icons/app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
      shortcuts: [
        { name: "Cucina", url: "/admin/cucina" },
        { name: "Ordini", url: "/admin/ordini" },
        { name: "Stampanti", url: "/admin/stampanti" },
      ],
    },
    { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=3600" } },
  );
}
