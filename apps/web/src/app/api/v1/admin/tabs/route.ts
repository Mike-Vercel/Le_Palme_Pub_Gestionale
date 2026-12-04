import { apiRoute } from "@/server/http";
import { listOpenTabs } from "@/server/services/orders/tabs";
import { keepPrintersAwake } from "@/server/services/printing/queue";

/**
 * Tables and takeaways open now ("Conti aperti"). Every page of the gestionale asks for them every
 * minute (the badge in the menu), so this is also the sign that someone is working: the print
 * computers stay awake.
 */
export const GET = apiRoute({ auth: "orders:read" }, async () => {
  const [tabs] = await Promise.all([listOpenTabs(), keepPrintersAwake()]);
  return { tabs };
});
