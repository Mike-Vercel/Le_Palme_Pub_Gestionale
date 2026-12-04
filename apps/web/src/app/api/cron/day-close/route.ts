import { assertCronRequest } from "@/server/cron";
import { apiRoute } from "@/server/http";
import { autoCloseDay } from "@/server/services/admin/day-close";

/**
 * Every morning (05:00 UTC = 06:00 in winter, 07:00 in summer): the day nobody closed by hand is
 * closed up to 06:00. The first request after 06:00 does it as well (see runOperations).
 */
export const maxDuration = 60;

export const GET = apiRoute({ auth: "public" }, async ({ req }) => {
  assertCronRequest(req.headers);
  return { closed: await autoCloseDay() };
});
