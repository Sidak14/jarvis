import { z } from "zod";
import { DEFAULT_VACUUM, DRIVE_MOVES, MAX_DRIVE_MS, VACUUM_ACTIONS, VACUUMS, VacuumError, matchRoom, vacuumByWords, type Room, type VacuumAction, type VacuumClient, type VacuumDef, type VacuumInfo, type VacuumSetting } from "../fridge/vacuum";
import { ToolNote, type AgentTool } from "./types";

// The Roborock vacuums for the assistant (Telegram and calls): what they are doing and where, cleaning rooms, the dock,
// settings, and driving one by remote control. These are free: a vacuum can't hurt anyone, and he wants "clean the kitchen"
// to just happen. Only what Home Assistant offers is here (see fridge/vacuum.ts); it has no camera picture to give.

export interface VacuumToolDeps {
  vacuums: VacuumClient;
  /** "dry" = test mode: say what would happen, send nothing. */
  writes: () => "dry" | "live";
  /** Sends a picture to the owner on Telegram (the map). */
  sendFile: ((data: Buffer, name: string, caption: string) => Promise<void>) | null;
}

const robotField = z
  .string()
  .optional()
  .describe(`Which vacuum: ${VACUUMS.map((v) => `'${v.id}' (${v.name})`).join(" or ")}. Leave it out when he doesn't say: the ${DEFAULT_VACUUM.name} is the one the house uses, unless the room or which one is running says otherwise.`);

function pickRobot(words: string | undefined): VacuumDef | undefined {
  if (!words) return undefined;
  const v = vacuumByWords(words);
  if (!v) throw new ToolNote(`there is no vacuum called '${words}'. They are: ${VACUUMS.map((x) => x.name).join(" and ")}`);
  return v;
}

/** Compact for the model: only what is known. */
function summary(i: VacuumInfo, rooms: Room[]) {
  return {
    robot: i.id,
    name: i.name,
    state: i.state,
    doing: i.status,
    battery: i.battery,
    in_room: i.room,
    progress_percent: i.progress,
    this_clean: i.state === "cleaning" || i.progress !== null ? { area: i.area, time: i.time } : undefined,
    error: i.error ?? undefined,
    dock_problem: i.dockError ?? undefined,
    water_tank_empty: i.waterShortage || undefined,
    floor: i.floor ?? undefined,
    dock_tanks: i.water.cleanTank || i.water.dirtyTank ? { clean_water: i.water.cleanTank, dirty_water: i.water.dirtyTank, cleaning_fluid: i.water.fluid, mop_attached: i.water.mopAttached, note: "Roborock only says ok / empty / full, never a percentage" } : undefined,
    water_per_tank: i.water.refill
      ? {
          cleans_since_tank_last_ran_out: i.water.refill.cleansSince,
          area_since_m2: i.water.refill.areaSince,
          average_cleans_per_tank: i.water.refill.perTank,
          tanks_measured: i.water.refill.tanks.length,
          note: i.water.refill.perTank === null
            ? `Not measured yet: counting started 23 Dec 2026 and needs the tank to run out twice. Until then the estimate is about 2 whole-house cleans per 4 L tank, from its clean history (about 106 m² and 13 mop washes a clean).${i.water.refill.measuring ? "" : " The count so far started on a part-used tank."}`
            : "Measured: Home Assistant counts the cleans between each time the clean-water tank runs out.",
        }
      : undefined,
    suction: i.fanSpeed,
    suction_options: i.fanSpeeds,
    settings: Object.fromEntries(i.settings.map((s) => [s.key, { now: s.value, options: s.options }])),
    routines: i.routines.map((r) => r.name),
    do_not_disturb: i.doNotDisturb,
    volume: i.volume,
    rooms: rooms.map((r) => r.name),
    parts_due: i.consumables.filter((c) => c.left.startsWith("-")).map((c) => `${c.name} (overdue)`),
    last_clean_ended: i.lastClean.ended,
    has_map: i.hasMap,
  };
}

export function vacuumTools(deps: VacuumToolDeps): AgentTool[] {
  const v = deps.vacuums;
  const dry = () => deps.writes() === "dry";
  const friendly = (err: unknown): never => {
    if (err instanceof VacuumError) throw new ToolNote(err.message);
    throw err;
  };
  const roomsOf = (id: string) => v.rooms(id).catch(() => [] as Room[]);

  /** The robot he means for a command with no room: the one named, else the only one out of its dock, else the everyday one. */
  async function busyRobot(words: string | undefined): Promise<VacuumDef> {
    const named = pickRobot(words);
    if (named) return named;
    const all = await v.list().catch(() => []);
    const out = all.filter((i) => !["docked", "unavailable"].includes(i.state));
    if (out.length === 1) return VACUUMS.find((x) => x.id === out[0].id)!;
    if (out.length > 1) throw new ToolNote(`both vacuums are out, so ask him which one: ${VACUUMS.map((x) => x.name).join(" or ")}`);
    return DEFAULT_VACUUM;
  }

  async function sendMap(id: string, caption: string): Promise<string> {
    if (!deps.sendFile) return "I can't send pictures here.";
    const pic = await v.map(id).catch(() => null);
    if (!pic) return "There is no map picture for it yet.";
    await deps.sendFile(Buffer.from(pic.body), `${id}-map.png`, caption);
    return "The map (with the robot on it) was sent to his Telegram.";
  }

  const tools: AgentTool[] = [];

  tools.push({
    name: "vacuum_status",
    working: "Checking the vacuum.",
    description:
      "The Roborock vacuums: what each is doing, which floor and room it is in ('where are you?'), battery, the dock's water tanks (clean water ok/empty, dirty water ok/full: no percentages exist), progress, errors, suction and mop settings, saved routines, its rooms, parts that are overdue. send_map also sends the map with the robot on it to his Telegram (use it for 'where is it', 'show me', 'show me the map'). There is NO camera view: if he asks for the camera, say Home Assistant can't show the robot's camera and offer the map instead.",
    schema: z.object({ robot: robotField, send_map: z.boolean().optional() }),
    gate: "free",
    run: async (a) => {
      const args = a as { robot?: string; send_map?: boolean };
      const one = pickRobot(args.robot);
      const infos = one ? [await v.info(one.id)] : await v.list();
      const out = await Promise.all(infos.map(async (i) => summary(i, await roomsOf(i.id))));
      let note = "";
      if (args.send_map) {
        const out = infos.filter((i) => !["docked", "unavailable"].includes(i.state));
        const target = one ?? (out.length === 1 ? VACUUMS.find((x) => x.id === out[0].id)! : DEFAULT_VACUUM);
        const i = infos.find((x) => x.id === target.id)!;
        note = await sendMap(target.id, `${target.name}: ${i.status ?? i.state}${i.room ? `, in the ${i.room}` : ""}`);
      }
      return JSON.stringify({ vacuums: out, ...(note ? { map: note } : {}) });
    },
  });

  const cleanSchema = z.object({
    robot: robotField,
    rooms: z.array(z.string()).max(12).optional().describe("Room names as he says them ('kitchen', 'living room'). Leave out to clean the whole map"),
    repeat: z.number().int().min(1).max(3).optional().describe("Passes over each room (default 1)"),
    suction: z.string().optional().describe("Suction for this clean, one of the robot's suction_options (quiet, balanced, turbo, max...)"),
    mode: z.string().optional().describe("Cleaning mode: vacuum, mop, or vac_and_mop (only what the robot offers)"),
  });
  tools.push({
    name: "vacuum_clean",
    working: "Sending the vacuum.",
    description:
      `Start a clean: particular rooms ('clean the kitchen and the laundry') or the whole floor it is on (no rooms). With no robot named it uses the ${DEFAULT_VACUUM.name} unless only the other one has those rooms. Rooms are those of the floor the robot is on now. Optional suction, mode (vacuum / mop / both) and passes. Returns what was sent; vacuum_status shows how it is going.`,
    schema: cleanSchema,
    gate: "free",
    run: async (a) => {
      const args = a as z.infer<typeof cleanSchema>;
      let robot = pickRobot(args.robot);
      const asked = (args.rooms ?? []).map((r) => r.trim()).filter(Boolean);
      let chosen: Room[] = [];
      if (asked.length) {
        const candidates = robot ? [robot] : VACUUMS;
        const fits: { robot: VacuumDef; rooms: Room[]; missing: string[] }[] = [];
        for (const c of candidates) {
          const rooms = await roomsOf(c.id);
          const matched = asked.map((w) => matchRoom(rooms, w));
          fits.push({ robot: c, rooms: matched.filter((r): r is Room => r !== null), missing: asked.filter((_, k) => matched[k] === null) });
        }
        const full = fits.filter((f) => f.missing.length === 0);
        if (full.length === 1) [robot, chosen] = [full[0].robot, full[0].rooms];
        // Both know the rooms: the everyday robot goes.
        else if (full.length > 1) [robot, chosen] = [(full.find((f) => f.robot.id === DEFAULT_VACUUM.id) ?? full[0]).robot, (full.find((f) => f.robot.id === DEFAULT_VACUUM.id) ?? full[0]).rooms];
        else {
          const lists = await Promise.all(candidates.map(async (c) => `${c.name}: ${(await roomsOf(c.id)).map((r) => r.name).join(", ") || "no rooms known yet"}`));
          throw new ToolNote(`couldn't find ${fits[0].missing.join(", ")} on ${robot ? `the ${robot.name}'s` : "either vacuum's"} map. The rooms are: ${lists.join(". ")}`);
        }
      } else if (!robot) {
        robot = DEFAULT_VACUUM;
      }
      const r = robot!;
      const what = chosen.length ? `the ${chosen.map((c) => c.name).join(", ")}` : "the whole house";
      if (dry()) return `Test mode: nothing was sent. The ${r.name} would have cleaned ${what}.`;
      try {
        if (args.mode) await v.setSetting(r.id, "cleaning_mode", args.mode);
        if (args.suction) await v.setFanSpeed(r.id, args.suction);
        if (chosen.length) await v.cleanRooms(r.id, chosen.map((c) => c.id), args.repeat ?? 1);
        else await v.action(r.id, "start");
      } catch (err) {
        friendly(err);
      }
      return `Sent: the ${r.name} is cleaning ${what}${args.repeat && args.repeat > 1 ? ` (${args.repeat} passes)` : ""}${args.mode ? `, mode ${args.mode}` : ""}${args.suction ? `, suction ${args.suction}` : ""}.`;
    },
  });

  const actions = Object.keys(VACUUM_ACTIONS) as [VacuumAction, ...VacuumAction[]];
  const cmdSchema = z.object({
    robot: robotField,
    action: z.enum(actions).optional().describe(Object.entries(VACUUM_ACTIONS).map(([k, d]) => `${k}: ${d}`).join("; ")),
    routine: z.string().optional().describe("Run one of the robot's saved routines instead (a name from vacuum_status)"),
  });
  tools.push({
    name: "vacuum_command",
    working: "Telling the vacuum.",
    description: "Pause, resume, stop, send it back to the dock ('go home'), make it beep so he can find it, spot clean, empty its bin into the dock, wash the mop, or run a saved routine. With no robot named it picks the one that is out.",
    schema: cmdSchema,
    gate: "free",
    run: async (a) => {
      const args = a as z.infer<typeof cmdSchema>;
      if (!args.action && !args.routine) return "Say which action or routine.";
      const r = args.action === "start" || args.routine ? (pickRobot(args.robot) ?? DEFAULT_VACUUM) : await busyRobot(args.robot);
      if (dry()) return `Test mode: nothing was sent (${args.routine ? `routine ${args.routine}` : args.action}, ${r.name}).`;
      try {
        if (args.routine) {
          const info = await v.info(r.id);
          const want = args.routine.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const hit = info.routines.find((x) => x.name.toLowerCase().includes(want) || x.id.replace(/_/g, " ").includes(want));
          if (!hit) throw new ToolNote(`the ${r.name} has no routine like '${args.routine}'. It has: ${info.routines.map((x) => x.name).join(", ") || "none"}`);
          await v.runRoutine(r.id, hit.id);
          return `Started the ${r.name}'s routine '${hit.name}'.`;
        }
        await v.action(r.id, args.action!);
      } catch (err) {
        friendly(err);
      }
      return `Sent '${args.action}' to the ${r.name}.`;
    },
  });

  const setSchema = z.object({
    robot: robotField,
    suction: z.string().optional(),
    cleaning_mode: z.string().optional().describe("vacuum, mop, vac_and_mop"),
    mop_mode: z.string().optional(),
    mop_water: z.string().optional().describe("How wet the mop is (the robot's mop_intensity options)"),
    dock_empty_mode: z.string().optional(),
    do_not_disturb: z.boolean().optional(),
    volume: z.number().min(0).max(100).optional(),
  });
  tools.push({
    name: "vacuum_settings",
    working: "Changing the vacuum's settings.",
    description: "Change a vacuum's settings without starting it: suction, cleaning mode, mop mode, mop water, how the dock empties it, do-not-disturb, voice volume. Options per robot are in vacuum_status.",
    schema: setSchema,
    gate: "free",
    run: async (a) => {
      const args = a as z.infer<typeof setSchema>;
      const r = pickRobot(args.robot) ?? DEFAULT_VACUUM;
      const done: string[] = [];
      if (dry()) return "Test mode: nothing was sent.";
      try {
        if (args.suction) (await v.setFanSpeed(r.id, args.suction), done.push(`suction ${args.suction}`));
        const sel: [VacuumSetting, string | undefined][] = [["cleaning_mode", args.cleaning_mode], ["mop_mode", args.mop_mode], ["mop_intensity", args.mop_water], ["dock_empty_mode", args.dock_empty_mode]];
        for (const [k, val] of sel) if (val) (await v.setSetting(r.id, k, val), done.push(`${k.replace(/_/g, " ")} ${val}`));
        if (args.do_not_disturb !== undefined) (await v.setDoNotDisturb(r.id, args.do_not_disturb), done.push(`do not disturb ${args.do_not_disturb ? "on" : "off"}`));
        if (args.volume !== undefined) (await v.setVolume(r.id, args.volume), done.push(`volume ${Math.round(args.volume)}`));
      } catch (err) {
        if (done.length && err instanceof VacuumError) throw new ToolNote(`set ${done.join(", ")}, then: ${err.message}`);
        friendly(err);
      }
      return done.length ? `The ${r.name}: ${done.join(", ")}.` : "Nothing to change.";
    },
  });

  const driveSchema = z.object({
    robot: robotField,
    moves: z
      .array(z.object({ move: z.enum(["start", "end", ...DRIVE_MOVES]), seconds: z.number().min(0.2).max(MAX_DRIVE_MS / 1000).optional() }))
      .min(1)
      .max(8)
      .describe("In order. 'start' puts it in remote control, 'end' hands it back. forward about 25 cm a second; back 20 cm a second; left/right turn about 70 degrees a second (a U-turn is left for 2.6 s). Default 1 second each"),
  });
  tools.push({
    name: "vacuum_drive",
    working: "Driving the vacuum.",
    description: "Remote control: drive a vacuum by hand (forward, back, turn left, turn right), like the joystick in the Roborock app. Start remote control first and end it when he is done (the fridge Vacuum page has a joystick too). It moves blind: there is no camera view.",
    schema: driveSchema,
    gate: "free",
    run: async (a) => {
      const args = a as z.infer<typeof driveSchema>;
      const r = await busyRobot(args.robot);
      if (dry()) return "Test mode: nothing was sent.";
      for (const m of args.moves) {
        const ms = Math.round((m.seconds ?? 1) * 1000);
        await v.drive(r.id, m.move, ms);
        // A move runs for its duration on the robot; wait it out so the next one doesn't cut it short.
        if (m.move !== "start" && m.move !== "end") await new Promise((res) => setTimeout(res, ms + 150));
      }
      return `Done: ${args.moves.map((m) => (m.seconds && m.move !== "start" && m.move !== "end" ? `${m.move} ${m.seconds}s` : m.move)).join(", ")} on the ${r.name}.${args.moves.at(-1)?.move === "end" ? "" : " Remote control is still on: end it when he is done."}`;
    },
  });

  return tools;
}

