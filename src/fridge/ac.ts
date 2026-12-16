// The ducted air conditioner (Actron ESP Plus) through Home Assistant's actron_connect integration. The page sends a small command
// (power, mode, fan, target, or one zone); parseAcCommand() checks it against these lists, so nothing else can be sent from the screen.

const ID = "aconnect001ec04a75db"; // the unit's block id, part of every entity id
export const AC_CLIMATE = `climate.${ID}_climate`;
export const AC_POWER = `switch.${ID}_power`;
/** A Home Assistant timer (homeassistant/config/packages/ac_timer.yaml): when it ends the AC is switched off. */
export const AC_TIMER = "timer.ac_off";
export const AC_TIMER_MAX_MIN = 24 * 60;

export const AC_ZONES = [
  { id: "family", name: "Family" },
  { id: "lounge", name: "Lounge" },
  { id: "rumpus", name: "Rumpus" },
  { id: "master_bed", name: "Master Bed" },
  { id: "khushi_room", name: "Khushi Room" },
  { id: "sidak_room", name: "Sidak Room" },
  { id: "guest_bed", name: "Guest Bed" },
] as const;
export type AcZoneId = (typeof AC_ZONES)[number]["id"];
export const acZoneSwitch = (id: string) => `switch.${ID}_zone_${id}`;
export const acZoneSensor = (id: string) => `sensor.${ID}_zone_temperature_${id}`;

/** Home Assistant's name for each mode, and what the page calls it. */
export const AC_MODES = { cool: "Cool", heat: "Heat", fan_only: "Fan", heat_cool: "Auto" } as const;
export type AcMode = keyof typeof AC_MODES;
export const AC_FANS = { low: "Low", medium: "Medium", high: "High" } as const;
export type AcFan = keyof typeof AC_FANS;
export const AC_MIN = 16;
export const AC_MAX = 30;
export const AC_STEP = 0.5;

export interface Ac {
  /** The power switch: "on" | "off" | "unavailable" */
  power: "on" | "off" | "unavailable";
  mode: string | null;
  /** What it is doing now: cooling, heating, idle, fan, off */
  action: string | null;
  fan: string | null;
  target: number | null;
  /** Room temperature at the unit */
  current: number | null;
  min: number;
  max: number;
  /** The "turn off after" timer: when it ends (ISO time), or null when none is running. */
  timerEndsAt: string | null;
  /** A zone's temperature is null while its sensor has no reading (the page hides it). */
  zones: { id: string; name: string; on: boolean | null; temp: number | null }[];
}

export type AcCommand =
  | { power: boolean }
  | { mode: AcMode }
  | { fan: AcFan }
  | { target: number }
  | { zone: AcZoneId; on: boolean }
  /** Turn the AC off after this many minutes (any whole number up to a day); 0 cancels the timer. */
  | { timer: number };

const has = (o: object, k: unknown): boolean => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);

/** One valid command, or null. The target is kept within the unit's range and in half-degree steps. */
export function parseAcCommand(body: unknown): AcCommand | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.zone === "string") {
    const zone = AC_ZONES.find((z) => z.id === b.zone);
    return zone && typeof b.on === "boolean" ? { zone: zone.id, on: b.on } : null;
  }
  if (typeof b.power === "boolean") return { power: b.power };
  if (typeof b.timer === "number") return Number.isInteger(b.timer) && b.timer >= 0 && b.timer <= AC_TIMER_MAX_MIN ? { timer: b.timer } : null;
  if (has(AC_MODES, b.mode)) return { mode: b.mode as AcMode };
  // No fan-speed command: the unit stays in its own (ESP) fan mode, which the API cannot select, so nobody changes it.
  if (typeof b.target === "number" && Number.isFinite(b.target)) {
    const t = Math.round(b.target / AC_STEP) * AC_STEP;
    return t >= AC_MIN && t <= AC_MAX ? { target: t } : null;
  }
  return null;
}
