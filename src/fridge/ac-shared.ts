import { config } from "../config";
import { createAcQueue, type AcQueue } from "./ac-queue";
import { haClient } from "./ha";

/** The one queue every air conditioner change goes through, from the fridge page and from the assistant. null without a Home Assistant token. */
export const sharedAcQueue: AcQueue | null = (() => {
  if (!config.HA_TOKEN) return null;
  const ha = haClient(config.HA_URL, config.HA_TOKEN);
  return createAcQueue({ send: (cmd) => ha.acSet(cmd), log: (m) => console.log(`[home] ${m}`) });
})();
