import { createAllowedOriginsCache } from "./origin-cache";

/** The process-wide cache of allowed origins, read through the store on a miss. */
export const allowedOrigins = createAllowedOriginsCache(async (endpointSlug) =>
  (await import("./store")).readAllowedOriginsForEndpointSlug(endpointSlug),
);
