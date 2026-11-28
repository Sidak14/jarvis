import type { HaClient } from "../fridge/ha";
import { settings } from "../settings";

// Arriving home opens the garage, but only if it is closed and the opener is reachable. Open, moving or unreadable: do nothing.

export type ArriveResult = "opened" | "already open" | "moving" | "unreadable" | "failed";

export async function openGarageOnArrival(ha: HaClient): Promise<ArriveResult> {
  try {
    const garage = await ha.garage();
    if (garage.state === "unavailable" || !garage.opener) return "unreadable";
    if (garage.state === "open") return "already open";
    if (garage.state !== "closed") return "moving";
    await ha.pressGarage("open");
    return "opened";
  } catch {
    return "failed";
  }
}

export type LightsResult = "on" | "already on" | "daytime" | "offline" | "failed";

/**
 * Arriving home at night turns the driveway lights on. Home Assistant decides (after sunset until 30 minutes before sunrise, and
 * only if the lights are confirmed off), switches them on, and turns them off again when the garage closes or after 5 minutes.
 * It answers with what it did: on, already on, daytime or offline. Offline lights are left alone.
 */
export async function driveLightsOnArrival(ha: HaClient): Promise<LightsResult> {
  try {
    const result = await ha.runScript("script.arrive_home_night_lights");
    return result === "on" || result === "already on" || result === "daytime" || result === "offline" ? result : "failed";
  } catch {
    return "failed";
  }
}

/** The Telegram message for arriving home, or null when there is nothing to say. `who` is "You're" or "Mum is". */
export function arrivalMessage(who: string, garage: ArriveResult | null, lights: LightsResult | null): string | null {
  const base =
    garage === "opened" ? `🏠 ${who} home: opening the garage.`
    : garage === "failed" ? `🏠 ${who} home, but I couldn't open the garage.`
    : garage === "unreadable" ? `🏠 ${who} home, but the garage door is unreadable so I left it.`
    : null;
  const note = lights === "offline" ? "The driveway lights are offline, so I left them." : lights === "failed" ? "I couldn't check the driveway lights." : null;
  if (!note) return base;
  return base ? `${base} ${note}` : `🏠 ${who} home. ${note}`;
}

export type LeaveResult = "closed" | "not open" | "opened a while ago" | "back home" | "unreadable" | "failed";

// The wait after leaving and the "opened recently" window are settings (location.* on the Home Assistant page).

/**
 * Someone left home: wait a bit, then if the garage is open and was opened a few minutes ago, close it.
 * (A door that has been open longer than that was opened on purpose.) Does nothing if they are back home by then.
 */
export async function closeGarageAfterLeaving(
  ha: HaClient,
  opts: { stillAway: () => boolean; sleep?: (ms: number) => Promise<void>; waitMs?: number; withinMs?: number },
): Promise<LeaveResult> {
  await (opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(opts.waitMs ?? settings.num("location.leave_wait_seconds") * 1000);
  try {
    if (!opts.stillAway()) return "back home";
    const garage = await ha.garage();
    if (garage.state === "unavailable" || !garage.opener) return "unreadable";
    if (garage.state !== "open") return "not open";
    const openFor = await ha.garageStateAgeMs();
    if (openFor === null) return "unreadable";
    if (openFor > (opts.withinMs ?? settings.num("location.left_open_minutes") * 60_000)) return "opened a while ago";
    await ha.pressGarage("close");
    return "closed";
  } catch {
    return "failed";
  }
}
