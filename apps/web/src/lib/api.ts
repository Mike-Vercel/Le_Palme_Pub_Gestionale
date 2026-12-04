import { createApiClient } from "@lepalme/api-client";

/** Browser API client: same-origin cookies, relative base URL. */
export const api = createApiClient({
  baseUrl: "/api/v1",
  headers: () => ({ "X-Client": "web" }),
});

export { ApiError } from "@lepalme/api-client";
