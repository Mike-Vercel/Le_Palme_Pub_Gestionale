import type { NextRequest } from "next/server";
import { AppError, isAppError } from "@/server/errors";
import { errorResponse, json } from "@/server/http";
import { logger } from "@/server/logger";
import { rateLimit } from "@/server/ratelimit";
import { clientIp, privacyHash } from "@/server/security";
import { authenticateAgent, syncAgent, syncInput } from "@/server/services/printing/agent";

/**
 * The restaurant print service ("Le Palme Stampa") calls this endpoint: results, printer states,
 * waiting tickets. It authenticates with its own key (Bearer), never with a user session.
 * While the restaurant is open the request may wait up to ~25 s for new tickets.
 */
export const maxDuration = 60;

const MAX_BODY = 256 * 1024;

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const log = logger.child({ requestId, path: "/api/v1/print-agent/sync" });
  try {
    const agent = await authenticateAgent(req.headers).catch(async (error: unknown) => {
      // Wrong keys are rate limited per address (valid print computers never get here).
      if (isAppError(error) && error.code === "UNAUTHENTICATED") {
        const r = await rateLimit(`print-agent-auth:${privacyHash(clientIp(req.headers))}`, 20, 600);
        if (!r.ok) throw new AppError("RATE_LIMITED", undefined, { retryAfterSeconds: r.retryAfterSeconds });
      }
      throw error;
    });
    const text = await req.text();
    if (text.length > MAX_BODY) throw new AppError("PAYLOAD_TOO_LARGE", "Richiesta troppo grande.");
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new AppError("BAD_REQUEST", "Formato della richiesta non valido.");
    }
    const result = await syncAgent(agent, syncInput.parse(body), req.signal);
    return json(result, { headers: { "X-Request-Id": requestId } });
  } catch (error) {
    return errorResponse(error, requestId, log);
  }
}
