// The Roborock vacuums, through Home Assistant's core "roborock" integration (see homeassistant/README.md).
// One client for the fridge page and for the assistant. This list IS the permission: the page and the assistant name a
// robot by id, an action by name, a room by its number on the robot's map; the Home Assistant entities are looked up here.
// What Home Assistant cannot do: show the robot's camera (Roborock's live video is a separate stream nothing here can play).

export interface VacuumDef {
  id: string;
  name: string;
  /** Other words for it ("the saros", "the old one"). */
  aliases: string[];
  /** The entity-id stem: vacuum.<p>, sensor.<p>_battery, select.<p>_mop_mode ... */
  prefix: string;
  vacuum: string;
}

export const VACUUMS: VacuumDef[] = [
  { id: "saros", name: "Saros 20", aliases: ["saros", "saros 20", "new one", "new vacuum", "new robot"], prefix: "saros_20", vacuum: "vacuum.saros_20" },
  { id: "s6", name: "S6 MaxV", aliases: ["s6", "s6 maxv", "s6 max v", "maxv", "old one", "old vacuum", "old robot"], prefix: "roborock_s6_maxv", vacuum: "vacuum.roborock_s6_maxv" },
];

/** The one the house uses day to day: what "the vacuum" means when he doesn't say which. */
export const DEFAULT_VACUUM: VacuumDef = VACUUMS[0];

export const vacuumById = (id: unknown): VacuumDef | undefined => VACUUMS.find((v) => v.id === id);
/** "the saros", "S6 MaxV", "old one" -> the robot, or undefined. */
export function vacuumByWords(words: string): VacuumDef | undefined {
  const t = norm(words);
  return VACUUMS.find((v) => v.id === t || norm(v.name) === t || v.aliases.some((a) => t === a || t.includes(a)));
}

/** Plain actions, each one Home Assistant service. */
export const VACUUM_ACTIONS = {
  start: "Start (or resume) cleaning",
  pause: "Pause",
  stop: "Stop",
  dock: "Go back to the dock",
  locate: "Play a sound so it can be found",
  spot: "Clean the spot it is on",
  empty_bin: "Empty the bin into the dock",
  wash_mop: "Wash the mop at the dock",
  stop_wash: "Stop washing the mop",
} as const;
export type VacuumAction = keyof typeof VACUUM_ACTIONS;
export const isVacuumAction = (a: unknown): a is VacuumAction => typeof a === "string" && Object.prototype.hasOwnProperty.call(VACUUM_ACTIONS, a);

/** The settings that are Home Assistant selects. Their options come from Home Assistant (each robot has its own). */
export const VACUUM_SETTINGS = { cleaning_mode: "Cleaning mode", mop_mode: "Mop mode", mop_intensity: "Mop water", dock_empty_mode: "Dock emptying" } as const;
export type VacuumSetting = keyof typeof VACUUM_SETTINGS;
export const isVacuumSetting = (s: unknown): s is VacuumSetting => typeof s === "string" && Object.prototype.hasOwnProperty.call(VACUUM_SETTINGS, s);

export const DRIVE_MOVES = ["forward", "back", "left", "right"] as const;
export type DriveMove = (typeof DRIVE_MOVES)[number];
export type DriveCommand = "start" | "end" | DriveMove;
export const isDriveCommand = (d: unknown): d is DriveCommand => d === "start" || d === "end" || (DRIVE_MOVES as readonly unknown[]).includes(d);
/** Speeds for remote control: metres a second and radians a second (positive omega turns left). Gentle on purpose. */
const MOVE: Record<DriveMove, { velocity: number; omega: number }> = {
  forward: { velocity: 0.25, omega: 0 },
  back: { velocity: -0.2, omega: 0 },
  left: { velocity: 0, omega: 1.2 },
  right: { velocity: 0, omega: -1.2 },
};
export const MAX_DRIVE_MS = 5000;

export interface Room {
  id: number;
  name: string;
}

export interface VacuumSettingState {
  key: VacuumSetting;
  label: string;
  value: string | null;
  options: string[];
}

export interface VacuumInfo {
  id: string;
  name: string;
  /** docked, cleaning, returning, paused, idle, error, or unavailable */
  state: string;
  /** What it is doing in more detail ("washing the mop"), or null. */
  status: string | null;
  battery: number | null;
  charging: boolean | null;
  room: string | null;
  /** Percent of the current clean, when the robot reports it. */
  progress: number | null;
  /** This clean (or the last one): area and time, with units ("86.1 m²", "120.6 min"). */
  area: string | null;
  time: string | null;
  error: string | null;
  dockError: string | null;
  waterShortage: boolean | null;
  /** The map (floor) the robot thinks it is on, e.g. "Downstairs". */
  floor: string | null;
  /** The dock's tanks and the mop, as the robot reports them. Roborock gives no percentages: only OK or not. */
  water: {
    /** "ok", "empty" (refill it) or null when the dock has no such tank. */
    cleanTank: "ok" | "empty" | null;
    /** "ok", "full" (empty it) or null. */
    dirtyTank: "ok" | "full" | null;
    /** Cleaning-fluid cartridge: "ok", "low" or null. */
    fluid: "ok" | "low" | null;
    mopAttached: boolean | null;
    /** Cleans per tank of clean water, counted by Home Assistant (packages/saros_water.yaml); null for a robot without it. */
    refill: TankCount | null;
  };
  fanSpeed: string | null;
  fanSpeeds: string[];
  settings: VacuumSettingState[];
  /** Saved routines from the Roborock app (Home Assistant buttons). */
  routines: { id: string; name: string }[];
  doNotDisturb: boolean | null;
  volume: number | null;
  /** Filter, brushes, sensors: what is left, with the unit ("53.6 h"). A negative number is overdue. */
  consumables: { name: string; left: string }[];
  lastClean: { began: string | null; ended: string | null };
  hasMap: boolean;
}

export interface TankCount {
  /** Cleans (and m²) since the tank last ran out. Only means "since the refill" once measuring is on. */
  cleansSince: number;
  areaSince: number;
  /** False until the tank has run out once: the count started on a part-used tank. */
  measuring: boolean;
  /** Each whole tank so far, newest first. */
  tanks: { cleans: number; area: number }[];
  /** Average cleans per tank, or null before the first whole tank. */
  perTank: number | null;
}

/** "2.5:260,2.0:212" (Home Assistant's input_text) -> the tanks. Anything malformed is skipped. */
export function parseTankHistory(text: string | null | undefined): { cleans: number; area: number }[] {
  return (text ?? "")
    .split(",")
    .map((x) => /^([0-9.]+):([0-9]+)$/.exec(x.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ cleans: Number(m[1]), area: Number(m[2]) }))
    .filter((t) => Number.isFinite(t.cleans) && t.cleans > 0);
}

export interface VacuumClient {
  list(): Promise<VacuumInfo[]>;
  info(id: string): Promise<VacuumInfo>;
  /** The rooms on the floor the robot is on now (the maps are cached a few minutes). Empty when Home Assistant has not read the map yet. */
  rooms(id: string): Promise<Room[]>;
  action(id: string, action: VacuumAction): Promise<void>;
  cleanRooms(id: string, roomIds: number[], repeat?: number): Promise<void>;
  setFanSpeed(id: string, speed: string): Promise<void>;
  setSetting(id: string, key: VacuumSetting, value: string): Promise<void>;
  runRoutine(id: string, routine: string): Promise<void>;
  setDoNotDisturb(id: string, on: boolean): Promise<void>;
  setVolume(id: string, percent: number): Promise<void>;
  /** The map picture (a PNG), with the robot on it, or null when there is none. */
  map(id: string): Promise<{ type: string; body: ArrayBuffer } | null>;
  /** Remote control: start, a short move, or end. A move starts remote control first if it is not on. */
  drive(id: string, cmd: DriveCommand, ms?: number): Promise<void>;
}

/** A clear message for the owner (an unknown robot, room or option). Anything else thrown is a real fault. */
export class VacuumError extends Error {}

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
interface HaState {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
}

const ROOMS_MS = 5 * 60_000;
type MapRooms = { name?: string; rooms?: Record<string, string> };

export function vacuumClient(baseUrl: string, token: string, fetchFn: FetchFn = fetch): VacuumClient {
  const base = baseUrl.replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const mapCache = new Map<string, { at: number; maps: MapRooms[] }>();
  const rc = new Map<string, { seq: number; at: number }>();

  const robot = (id: string): VacuumDef => {
    const v = vacuumById(id);
    if (!v) throw new VacuumError(`there is no vacuum called ${id}`);
    return v;
  };
  async function call(path: string, body: Record<string, unknown>, timeout = 15_000): Promise<Response> {
    const res = await fetchFn(`${base}/api/services/${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    return res;
  }
  const command = (v: VacuumDef, cmd: string, params?: unknown) => call("vacuum/send_command", { entity_id: v.vacuum, command: cmd, ...(params === undefined ? {} : { params }) });
  async function allStates(): Promise<HaState[]> {
    const res = await fetchFn(`${base}/api/states`, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    return (await res.json()) as HaState[];
  }

  function describe(v: VacuumDef, all: HaState[]): VacuumInfo {
    const mine = all.filter((s) => s.entity_id.split(".")[1]?.startsWith(v.prefix));
    const by = new Map(mine.map((s) => [s.entity_id, s]));
    const get = (domain: string, key: string) => by.get(`${domain}.${v.prefix}_${key}`);
    const text = (s: HaState | undefined) => (s && s.state !== "unknown" && s.state !== "unavailable" && s.state !== "" ? s.state : null);
    const num = (s: HaState | undefined) => {
      const t = text(s);
      const n = t === null ? NaN : Number(t);
      return Number.isFinite(n) ? n : null;
    };
    const bool = (s: HaState | undefined) => (s?.state === "on" ? true : s?.state === "off" ? false : null);
    const withUnit = (s: HaState | undefined) => {
      const n = num(s);
      if (n === null) return null;
      const unit = typeof s?.attributes?.unit_of_measurement === "string" ? ` ${s.attributes.unit_of_measurement}` : "";
      return `${Math.round(n * 10) / 10}${unit}`;
    };
    // Home Assistant's dock tank sensors are "problem" sensors: on = needs attention.
    const tank = <T extends string>(s: HaState | undefined, bad: T): "ok" | T | null => (s?.state === "on" ? bad : s?.state === "off" ? "ok" : null);
    const tankCount = (): TankCount | null => {
      const since = num(get("input_number", "cleans_since_refill"));
      if (since === null) return null;
      const tanks = parseTankHistory(text(get("input_text", "tank_history")));
      const avg = tanks.length ? tanks.reduce((n, t) => n + t.cleans, 0) / tanks.length : null;
      return {
        cleansSince: Math.max(0, since),
        areaSince: Math.max(0, Math.round(num(get("input_number", "area_since_refill")) ?? 0)),
        measuring: bool(get("input_boolean", "tank_measuring")) === true,
        tanks,
        perTank: avg === null ? null : Math.round(avg * 10) / 10,
      };
    };
    const human = (t: string | null) => (t === null ? null : t.replace(/_/g, " "));
    const vac = by.get(v.vacuum);
    const a = vac?.attributes ?? {};
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((o): o is string => typeof o === "string" && o !== "unknown") : []);
    const err = text(get("sensor", "vacuum_error"));
    const dockErr = text(get("sensor", "dock_dock_error"));
    return {
      id: v.id,
      name: v.name,
      state: vac && vac.state !== "unknown" ? vac.state : "unavailable",
      status: human(text(get("sensor", "status"))),
      battery: num(get("sensor", "battery")),
      charging: bool(get("binary_sensor", "charging")),
      room: text(get("sensor", "current_room")),
      progress: num(get("sensor", "cleaning_progress")),
      area: withUnit(get("sensor", "cleaning_area")),
      time: withUnit(get("sensor", "cleaning_time")),
      error: err && err !== "none" ? human(err) : null,
      dockError: dockErr && dockErr !== "ok" ? human(dockErr) : null,
      waterShortage: bool(get("binary_sensor", "water_shortage")),
      floor: text(get("select", "selected_map")),
      water: {
        cleanTank: tank(get("binary_sensor", "dock_clean_water_box"), "empty"),
        dirtyTank: tank(get("binary_sensor", "dock_dirty_water_box"), "full"),
        fluid: tank(get("binary_sensor", "dock_cleaning_fluid"), "low"),
        mopAttached: bool(get("binary_sensor", "mop_attached")),
        refill: tankCount(),
      },
      fanSpeed: typeof a.fan_speed === "string" ? a.fan_speed : null,
      fanSpeeds: list(a.fan_speed_list).filter((s) => s !== "custom"),
      settings: (Object.keys(VACUUM_SETTINGS) as VacuumSetting[])
        .map((key) => ({ key, s: get("select", key) }))
        .filter((x) => x.s && x.s.state !== "unavailable")
        .map(({ key, s }) => ({ key, label: VACUUM_SETTINGS[key], value: text(s), options: list(s!.attributes?.options).filter((o) => o !== "custom" && o !== "custom_water_flow") })),
      routines: mine
        .filter((s) => s.entity_id.startsWith(`button.${v.prefix}_`) && !s.entity_id.includes("_dock_") && s.state !== "unavailable")
        .map((s) => ({ id: s.entity_id.slice(`button.${v.prefix}_`.length), name: String(s.attributes?.friendly_name ?? s.entity_id).replace(new RegExp(`^${v.name}\\s*`, "i"), "").replace(/^Roborock\s+\S+\s+\S+\s*/i, "").replace(/\s+/g, " ").trim() })),
      doNotDisturb: bool(get("switch", "do_not_disturb")),
      volume: num(get("number", "volume")),
      consumables: (
        [
          ["main_brush_time_left", "Main brush"],
          ["side_brush_time_left", "Side brush"],
          ["filter_time_left", "Filter"],
          ["sensor_time_left", "Sensors"],
          ["dock_strainer_time_left", "Dock strainer"],
        ] as const
      )
        .map(([key, name]): { name: string; left: string | null } => ({ name, left: withUnit(get("sensor", key)) }))
        .filter((c): c is { name: string; left: string } => c.left !== null),
      lastClean: { began: text(get("sensor", "last_clean_begin")), ended: text(get("sensor", "last_clean_end")) },
      hasMap: mine.some((s) => s.entity_id.startsWith(`image.${v.prefix}_`)),
    };
  }

  async function options(v: VacuumDef, entity: string): Promise<string[]> {
    const res = await fetchFn(`${base}/api/states/${entity}`, { headers, signal: AbortSignal.timeout(5000) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    const s = (await res.json()) as HaState;
    const key = entity.startsWith("vacuum.") ? "fan_speed_list" : "options";
    const o = s.attributes?.[key];
    return Array.isArray(o) ? o.filter((x): x is string => typeof x === "string") : [];
  }

  return {
    async list() {
      const all = await allStates();
      return VACUUMS.map((v) => describe(v, all));
    },

    async info(id) {
      return describe(robot(id), await allStates());
    },

    async rooms(id) {
      const v = robot(id);
      // The floor it is on now: read every time (cheap), so the rooms follow the robot upstairs and down.
      const selRes = await fetchFn(`${base}/api/states/select.${v.prefix}_selected_map`, { headers, signal: AbortSignal.timeout(5000) }).catch(() => null);
      const selected = selRes?.ok ? ((await selRes.json()) as HaState).state : undefined;
      const hit = mapCache.get(v.id);
      let maps = hit?.maps ?? [];
      if (!hit || Date.now() - hit.at >= ROOMS_MS || !maps.some((m) => m.name === selected)) {
        const res = await call("roborock/get_maps?return_response", { entity_id: v.vacuum }, 30_000).catch((err) => {
          if (hit) return null; // keep the maps we had
          throw err;
        });
        if (res) {
          const body = (await res.json()) as { service_response?: Record<string, { maps?: MapRooms[] }> };
          const fresh = body.service_response?.[v.vacuum]?.maps ?? [];
          // The robot refuses to list its maps while it is busy; keep what we had rather than forget the rooms.
          if (fresh.length || !hit) mapCache.set(v.id, { at: Date.now(), maps: fresh });
          if (fresh.length) maps = fresh;
        }
      }
      // The current map is the one the "selected map" select names; failing that, the one with the most rooms.
      const map = maps.find((m) => m.name === selected) ?? [...maps].sort((x, y) => Object.keys(y.rooms ?? {}).length - Object.keys(x.rooms ?? {}).length)[0];
      return Object.entries(map?.rooms ?? {})
        .map(([k, name]) => ({ id: Number(k), name: String(name) }))
        .filter((r) => Number.isInteger(r.id) && r.name.trim() !== "")
        .sort((x, y) => x.name.localeCompare(y.name));
    },

    async action(id, action) {
      const v = robot(id);
      switch (action) {
        case "start": return void (await call("vacuum/start", { entity_id: v.vacuum }));
        case "pause": return void (await call("vacuum/pause", { entity_id: v.vacuum }));
        case "stop": return void (await call("vacuum/stop", { entity_id: v.vacuum }));
        case "dock": return void (await call("vacuum/return_to_base", { entity_id: v.vacuum }));
        case "locate": return void (await call("vacuum/locate", { entity_id: v.vacuum }));
        case "spot": return void (await call("vacuum/clean_spot", { entity_id: v.vacuum }));
        case "empty_bin": return void (await command(v, "app_start_collect_dust"));
        case "wash_mop": return void (await command(v, "app_start_wash"));
        case "stop_wash": return void (await command(v, "app_stop_wash"));
      }
    },

    async cleanRooms(id, roomIds, repeat = 1) {
      const v = robot(id);
      const known = new Set((await this.rooms(id)).map((r) => r.id));
      const ids = [...new Set(roomIds)];
      if (ids.length === 0) throw new VacuumError("no rooms were given");
      const bad = ids.filter((r) => !known.has(r));
      if (bad.length) throw new VacuumError(`the ${v.name} has no room ${bad.join(", ")} on its map`);
      const times = Math.min(3, Math.max(1, Math.round(repeat)));
      await command(v, "app_segment_clean", [{ segments: ids, repeat: times }]);
    },

    async setFanSpeed(id, speed) {
      const v = robot(id);
      if (!(await options(v, v.vacuum)).includes(speed)) throw new VacuumError(`the ${v.name} has no suction setting called ${speed}`);
      await call("vacuum/set_fan_speed", { entity_id: v.vacuum, fan_speed: speed });
    },

    async setSetting(id, key, value) {
      const v = robot(id);
      if (!isVacuumSetting(key)) throw new VacuumError(`there is no setting called ${key}`);
      const entity = `select.${v.prefix}_${key}`;
      const opts = await options(v, entity);
      if (opts.length === 0) throw new VacuumError(`the ${v.name} has no ${VACUUM_SETTINGS[key].toLowerCase()} setting`);
      if (!opts.includes(value)) throw new VacuumError(`${value} is not a ${VACUUM_SETTINGS[key].toLowerCase()} the ${v.name} has (it has ${opts.filter((o) => o !== "unknown").join(", ")})`);
      await call("select/select_option", { entity_id: entity, option: value });
    },

    async runRoutine(id, routine) {
      const v = robot(id);
      const info = describe(v, await allStates());
      const r = info.routines.find((x) => x.id === routine);
      if (!r) throw new VacuumError(`the ${v.name} has no routine ${routine}${info.routines.length ? ` (it has ${info.routines.map((x) => x.name).join(", ")})` : ""}`);
      await call("button/press", { entity_id: `button.${v.prefix}_${r.id}` });
    },

    async setDoNotDisturb(id, on) {
      const v = robot(id);
      await call(`switch/${on ? "turn_on" : "turn_off"}`, { entity_id: `switch.${v.prefix}_do_not_disturb` });
    },

    async setVolume(id, percent) {
      const v = robot(id);
      await call("number/set_value", { entity_id: `number.${v.prefix}_volume`, value: Math.min(100, Math.max(0, Math.round(percent))) });
    },

    async map(id) {
      const v = robot(id);
      const all = await allStates();
      const images = all.filter((s) => s.entity_id.startsWith(`image.${v.prefix}_`) && s.state !== "unavailable");
      if (images.length === 0) return null;
      const selected = all.find((s) => s.entity_id === `select.${v.prefix}_selected_map`)?.state;
      const pick = images.find((s) => selected && s.entity_id === `image.${v.prefix}_${norm(selected).replace(/ /g, "_")}`) ?? images[0];
      const res = await fetchFn(`${base}/api/image_proxy/${pick.entity_id}`, { headers, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
      return { type: res.headers.get("content-type") ?? "image/png", body: await res.arrayBuffer() };
    },

    async drive(id, cmd, ms = 1000) {
      const v = robot(id);
      const now = Date.now();
      const s = rc.get(v.id);
      if (cmd === "end") {
        rc.delete(v.id);
        return void (await command(v, "app_rc_end", [{ seqnum: (s?.seq ?? 0) + 1 }]));
      }
      // Remote control times out on the robot after a while with no moves; start it again if it has been quiet.
      if (cmd === "start" || !s || now - s.at > 25_000) {
        await command(v, "app_rc_start", [{ seqnum: 1 }]);
        rc.set(v.id, { seq: 1, at: now });
        if (cmd === "start") return;
      }
      const st = rc.get(v.id)!;
      st.seq += 1;
      st.at = now;
      const { velocity, omega } = MOVE[cmd];
      await command(v, "app_rc_move", [{ omega, velocity, seqnum: st.seq, duration: Math.min(MAX_DRIVE_MS, Math.max(200, Math.round(ms))) }]);
    },
  };
}

// ---- rooms by name
function norm(s: string): string {
  return s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
const FILLER = new Set(["the", "and", "room", "a", "my", "area", "in", "of"]);
const words = (s: string) => norm(s).split(" ").filter((w) => w && !FILLER.has(w)).map((w) => w.replace(/s$/, ""));

/** "kitchen", "living room", "the guest bathroom" -> the room on the map. Returns null when nothing (or more than one equally) fits. */
export function matchRoom(rooms: Room[], asked: string): Room | null {
  const t = norm(asked);
  if (!t) return null;
  const exact = rooms.find((r) => norm(r.name) === t);
  if (exact) return exact;
  const want = words(asked);
  if (want.length === 0) return null;
  let best: Room | null = null;
  let bestScore = 0;
  let tie = false;
  for (const r of rooms) {
    const have = words(r.name);
    const hits = want.filter((w) => have.includes(w)).length;
    if (hits === 0) continue;
    // Everything he said is in the name, and the name has little else: a strong match.
    const score = hits / want.length + hits / have.length / 2;
    if (score > bestScore) [best, bestScore, tie] = [r, score, false];
    else if (score === bestScore) tie = true;
  }
  return tie ? null : best;
}
