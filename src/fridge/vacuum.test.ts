import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchRoom, vacuumByWords, vacuumClient, VacuumError, type Room } from "./vacuum";
import { createHomeApp } from "./routes";
import { vacuumTools } from "../agent/vacuum-tools";
import { ToolNote } from "../agent/types";

// A pretend Home Assistant with both robots: the Saros out cleaning, the S6 docked.
function fakeHa() {
  const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state, attributes });
  const states = [
    st("vacuum.saros_20", "cleaning", { fan_speed: "balanced", fan_speed_list: ["quiet", "balanced", "turbo", "max", "custom"] }),
    st("sensor.saros_20_status", "segment_cleaning"),
    st("sensor.saros_20_battery", "64", { unit_of_measurement: "%" }),
    st("sensor.saros_20_current_room", "Bedroom"),
    st("sensor.saros_20_cleaning_progress", "40"),
    st("sensor.saros_20_cleaning_area", "12.34", { unit_of_measurement: "m²" }),
    st("sensor.saros_20_vacuum_error", "none"),
    st("sensor.saros_20_dock_dock_error", "ok"),
    st("sensor.saros_20_filter_time_left", "-3.5", { unit_of_measurement: "h" }),
    st("select.saros_20_mop_mode", "standard", { options: ["standard", "deep_plus", "custom"] }),
    st("select.saros_20_cleaning_mode", "unknown", { options: ["vacuum", "vac_and_mop", "mop"] }),
    st("select.saros_20_dock_empty_mode", "smart", { options: ["unknown", "smart", "max"] }),
    st("select.saros_20_selected_map", "Upstairs"),
    st("button.saros_20_deep", "unknown", { friendly_name: "Saros 20 Deep" }),
    st("button.saros_20_dock_resolve_dock_error", "unknown", { friendly_name: "Saros 20 Dock Resolve dock error" }),
    st("switch.saros_20_do_not_disturb", "on"),
    st("binary_sensor.saros_20_dock_clean_water_box", "on", { device_class: "problem" }),
    st("binary_sensor.saros_20_dock_dirty_water_box", "off", { device_class: "problem" }),
    st("binary_sensor.saros_20_mop_attached", "on"),
    st("input_number.saros_20_cleans_since_refill", "1.5"),
    st("input_number.saros_20_area_since_refill", "160.4"),
    st("input_text.saros_20_tank_history", "2.5:260,junk,2.0:212"),
    st("input_boolean.saros_20_tank_measuring", "on"),
    st("vacuum.roborock_s6_maxv", "docked", { fan_speed_list: ["quiet", "balanced", "gentle"] }),
    st("sensor.roborock_s6_maxv_battery", "100"),
    st("image.roborock_s6_maxv_map1", "2026-12-23T09:10:45Z"),
    st("select.roborock_s6_maxv_selected_map", "Map1"),
    st("switch.shellyswitch25_c8c9a37a653a_channel_2", "off"),
  ];
  const maps: Record<string, unknown> = {
    "vacuum.saros_20": { maps: [{ name: "Downstairs", rooms: { "1": "Garage" } }, { name: "Upstairs", rooms: { "16": "Bedroom", "17": "Study" } }] },
    "vacuum.roborock_s6_maxv": { maps: [{ name: "Map1", rooms: { "16": "Meditation and living room", "17": "Laundry", "21": "Guest Bathroom", "22": "Kitchen and dining" } }] },
  };
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const auth: string[] = [];
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    auth.push(String((init?.headers as Record<string, string>)?.Authorization));
    const path = url.replace("http://ha.test", "");
    if (path === "/api/states") return Response.json(states);
    if (path.startsWith("/api/states/")) {
      const s = states.find((x) => x.entity_id === path.slice(12));
      return s ? Response.json(s) : new Response("", { status: 404 });
    }
    if (path.startsWith("/api/image_proxy/")) return new Response("png", { headers: { "content-type": "image/png" } });
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path: path.replace("/api/services/", ""), body });
    if (path.startsWith("/api/services/roborock/get_maps")) return Response.json({ service_response: { [String(body.entity_id)]: maps[String(body.entity_id)] } });
    return Response.json([]);
  };
  return { client: vacuumClient("http://ha.test/", "tok", fetchFn), calls, auth, states, maps };
}

describe("vacuums: reading", () => {
  it("describes each robot from Home Assistant, leaving out what isn't known", async () => {
    const { client, auth } = fakeHa();
    const [saros, s6] = await client.list();
    assert.equal(saros.state, "cleaning");
    assert.equal(saros.status, "segment cleaning");
    assert.equal(saros.battery, 64);
    assert.equal(saros.room, "Bedroom");
    assert.equal(saros.area, "12.3 m²");
    assert.equal(saros.error, null); // "none" is not an error
    assert.equal(saros.dockError, null); // "ok" is not a problem
    assert.deepEqual(saros.fanSpeeds, ["quiet", "balanced", "turbo", "max"]); // no "custom"
    assert.deepEqual(saros.settings.find((s) => s.key === "mop_mode"), { key: "mop_mode", label: "Mop mode", value: "standard", options: ["standard", "deep_plus"] });
    assert.equal(saros.settings.find((s) => s.key === "cleaning_mode")!.value, null);
    assert.deepEqual(saros.routines, [{ id: "deep", name: "Deep" }]); // the dock's error button is not a routine
    assert.deepEqual(saros.consumables, [{ name: "Filter", left: "-3.5 h" }]);
    assert.equal(saros.doNotDisturb, true);
    assert.equal(saros.hasMap, false);
    assert.equal(saros.floor, "Upstairs");
    // Roborock only says whether a tank needs attention; no cleaning-fluid sensor means null, not "ok".
    assert.deepEqual(saros.water, {
      cleanTank: "empty",
      dirtyTank: "ok",
      fluid: null,
      mopAttached: true,
      // Cleans per tank from Home Assistant's count: the malformed entry is skipped.
      refill: { cleansSince: 1.5, areaSince: 160, measuring: true, tanks: [{ cleans: 2.5, area: 260 }, { cleans: 2, area: 212 }], perTank: 2.3 },
    });
    assert.deepEqual(s6.water, { cleanTank: null, dirtyTank: null, fluid: null, mopAttached: null, refill: null });
    assert.equal(s6.state, "docked");
    assert.equal(s6.hasMap, true);
    assert.ok(auth.every((a) => a === "Bearer tok"));
  });

  it("lists the rooms of the robot's current map", async () => {
    const { client } = fakeHa();
    assert.deepEqual(await client.rooms("saros"), [{ id: 16, name: "Bedroom" }, { id: 17, name: "Study" }]);
    assert.equal((await client.rooms("s6")).length, 4);
  });

  it("the rooms follow the robot to another floor at once, without waiting for the cache", async () => {
    const { client, states } = fakeHa();
    assert.equal((await client.rooms("saros"))[0].name, "Bedroom");
    states.find((x) => x.entity_id === "select.saros_20_selected_map")!.state = "Downstairs";
    assert.deepEqual(await client.rooms("saros"), [{ id: 1, name: "Garage" }]);
  });

  it("keeps the rooms it knew when the robot is too busy to list its maps", async () => {
    const { client, maps } = fakeHa();
    await client.rooms("s6");
    maps["vacuum.roborock_s6_maxv"] = { maps: [] };
    assert.equal((await client.rooms("s6")).length, 4);
  });

  it("finds a robot by what he calls it", () => {
    assert.equal(vacuumByWords("the Saros")?.id, "saros");
    assert.equal(vacuumByWords("S6 MaxV")?.id, "s6");
    assert.equal(vacuumByWords("old one")?.id, "s6");
    assert.equal(vacuumByWords("dyson"), undefined);
  });

  it("matches rooms the way he says them, and refuses a guess between two", () => {
    const rooms: Room[] = [
      { id: 16, name: "Meditation and living room" },
      { id: 17, name: "Laundry" },
      { id: 19, name: "Guest room" },
      { id: 21, name: "Guest Bathroom" },
      { id: 22, name: "Kitchen and dining" },
    ];
    assert.equal(matchRoom(rooms, "kitchen")?.id, 22);
    assert.equal(matchRoom(rooms, "the living room")?.id, 16);
    assert.equal(matchRoom(rooms, "laundry")?.id, 17);
    assert.equal(matchRoom(rooms, "guest bathroom")?.id, 21);
    assert.equal(matchRoom(rooms, "guest room")?.id, 19);
    assert.equal(matchRoom(rooms, "garage"), null);
  });
});

describe("vacuums: commands", () => {
  it("sends each action to its one Home Assistant service, on the right robot", async () => {
    const { client, calls } = fakeHa();
    await client.action("s6", "dock");
    await client.action("saros", "empty_bin");
    assert.deepEqual(calls, [
      { path: "vacuum/return_to_base", body: { entity_id: "vacuum.roborock_s6_maxv" } },
      { path: "vacuum/send_command", body: { entity_id: "vacuum.saros_20", command: "app_start_collect_dust" } },
    ]);
  });

  it("cleans only rooms that are on the robot's map, with at most 3 passes", async () => {
    const { client, calls } = fakeHa();
    await client.cleanRooms("s6", [22, 17], 9);
    assert.deepEqual(calls.at(-1), { path: "vacuum/send_command", body: { entity_id: "vacuum.roborock_s6_maxv", command: "app_segment_clean", params: [{ segments: [22, 17], repeat: 3 }] } });
    const before = calls.length;
    await assert.rejects(client.cleanRooms("s6", [99]), VacuumError);
    await assert.rejects(client.cleanRooms("s6", []), VacuumError);
    assert.equal(calls.filter((c) => c.path === "vacuum/send_command").length, calls.slice(0, before).filter((c) => c.path === "vacuum/send_command").length);
  });

  it("only sets options the robot itself offers", async () => {
    const { client, calls } = fakeHa();
    await client.setSetting("saros", "mop_mode", "deep_plus");
    assert.deepEqual(calls.at(-1), { path: "select/select_option", body: { entity_id: "select.saros_20_mop_mode", option: "deep_plus" } });
    await assert.rejects(client.setSetting("saros", "mop_mode", "lava"), VacuumError);
    await assert.rejects(client.setSetting("s6", "mop_mode", "standard"), VacuumError); // the S6 has no mop mode
    await assert.rejects(client.setFanSpeed("s6", "turbo"), VacuumError);
    await client.setFanSpeed("s6", "gentle");
    assert.deepEqual(calls.at(-1), { path: "vacuum/set_fan_speed", body: { entity_id: "vacuum.roborock_s6_maxv", fan_speed: "gentle" } });
    await assert.rejects(client.runRoutine("saros", "dock_resolve_dock_error"), VacuumError);
    await client.runRoutine("saros", "deep");
    assert.deepEqual(calls.at(-1), { path: "button/press", body: { entity_id: "button.saros_20_deep" } });
    await assert.rejects(client.action("dyson", "start"), VacuumError);
  });

  it("remote control starts itself before the first move, numbers each move, and caps how long one lasts", async () => {
    const { client, calls } = fakeHa();
    await client.drive("s6", "forward", 60_000);
    await client.drive("s6", "left", 500);
    await client.drive("s6", "end");
    const sent = calls.map((c) => [c.body.command, c.body.params]);
    assert.deepEqual(sent, [
      ["app_rc_start", [{ seqnum: 1 }]],
      ["app_rc_move", [{ omega: 0, velocity: 0.25, seqnum: 2, duration: 5000 }]],
      ["app_rc_move", [{ omega: 1.2, velocity: 0, seqnum: 3, duration: 500 }]],
      ["app_rc_end", [{ seqnum: 4 }]],
    ]);
  });

  it("gives the map picture, or null for a robot with none", async () => {
    const { client } = fakeHa();
    assert.equal(new TextDecoder().decode((await client.map("s6"))!.body), "png");
    assert.equal(await client.map("saros"), null);
  });
});

describe("vacuums: the assistant's tools", () => {
  const make = (writes: "dry" | "live" = "live") => {
    const f = fakeHa();
    const sent: string[] = [];
    const tools = vacuumTools({ vacuums: f.client, writes: () => writes, sendFile: async (_d, name, caption) => void sent.push(`${name}: ${caption}`) });
    const run = (name: string, args: unknown) => tools.find((t) => t.name === name)!.run(args as never, { now: new Date(), channel: "telegram" });
    return { ...f, run, sent };
  };

  it("all of them run without a yes", () => {
    const { run } = make();
    void run;
    for (const t of vacuumTools({ vacuums: fakeHa().client, writes: () => "live", sendFile: null })) assert.equal(t.gate, "free", t.name);
  });

  it("'clean the kitchen and the laundry' finds the robot whose map has them", async () => {
    const { run, calls } = make();
    const out = await run("vacuum_clean", { rooms: ["kitchen", "laundry"] });
    assert.match(out, /S6 MaxV is cleaning the Kitchen and dining, Laundry/);
    assert.deepEqual(calls.at(-1)!.body.params, [{ segments: [22, 17], repeat: 1 }]);
  });

  it("says which rooms there are when one isn't on any map, and sends nothing", async () => {
    const { run, calls } = make();
    await assert.rejects(run("vacuum_clean", { rooms: ["sauna"] }), (e: Error) => e instanceof ToolNote && /Laundry/.test(e.message) && /Bedroom/.test(e.message));
    assert.ok(!calls.some((c) => c.path === "vacuum/send_command"));
  });

  it("the Saros is 'the vacuum': it cleans when no robot is named, and wins a room both robots have", async () => {
    const a = make();
    assert.match(await a.run("vacuum_clean", {}), /Saros 20 is cleaning the whole house/);
    assert.deepEqual(a.calls.at(-1), { path: "vacuum/start", body: { entity_id: "vacuum.saros_20" } });
    const b = make();
    b.maps["vacuum.saros_20"] = { maps: [{ name: "Upstairs", rooms: { "3": "Laundry" } }] };
    assert.match(await b.run("vacuum_clean", { rooms: ["laundry"] }), /Saros 20 is cleaning the Laundry/);
    const c = make();
    assert.match(await c.run("vacuum_clean", { robot: "old one", rooms: ["laundry"] }), /S6 MaxV/);
  });

  it("in test mode sends nothing", async () => {
    const dry = make("dry");
    assert.match(await dry.run("vacuum_clean", { robot: "s6" }), /Test mode/);
    assert.ok(!dry.calls.some((c) => c.path.startsWith("vacuum/")));
  });

  it("'go home' with no robot named sends the one that is out", async () => {
    const { run, calls } = make();
    await run("vacuum_command", { action: "dock" });
    assert.deepEqual(calls.at(-1), { path: "vacuum/return_to_base", body: { entity_id: "vacuum.saros_20" } });
  });

  it("'where are you' gives the room and sends the map", async () => {
    const { run, sent } = make();
    const out = JSON.parse(await run("vacuum_status", { robot: "s6", send_map: true })) as { vacuums: { in_room: string | null }[]; map: string };
    assert.match(out.map, /sent to his Telegram/);
    assert.deepEqual(sent, ["s6-map.png: S6 MaxV: docked"]);
  });
});

describe("vacuums: the fridge page", () => {
  const IN = { host: "127.0.0.1:8080" };
  const make = () => {
    const f = fakeHa();
    const app = createHomeApp({ access: { localHosts: [IN.host], publicHost: "jarvis.test", emails: [] }, ha: null, vacuums: f.client, people: () => [], week: async () => [], publicDir: "public" });
    const post = (path: string, body: unknown, headers: Record<string, string> = { "x-fridge": "1" }) => app.request(path, { method: "POST", headers: { ...IN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { ...f, app, post };
  };

  it("serves the page and its script, and lists the robots with rooms but no entity ids or token", async () => {
    const { app } = make();
    assert.match(await (await app.request("/vacuum", { headers: IN })).text(), /Remote control/);
    assert.equal((await app.request("/assets/vacuum.js", { headers: IN })).status, 200);
    const text = await (await app.request("/api/vacuums", { headers: IN })).text();
    assert.ok(text.includes("Kitchen and dining") && text.includes("Saros 20"));
    assert.ok(!text.includes("vacuum.saros_20") && !text.includes("select.") && !text.includes("tok"));
    assert.equal((await app.request("/api/vacuums", { headers: { host: "jarvis.test", "cf-connecting-ip": "198.51.100.1" } })).status, 403);
  });

  it("takes only checked commands, from our own page", async () => {
    const { post, calls } = make();
    assert.equal((await post("/api/vacuum/s6", { action: "dock" }, {})).status, 403); // no X-Fridge header
    assert.equal((await post("/api/vacuum/dyson", { action: "dock" })).status, 404);
    assert.equal((await post("/api/vacuum/s6", { action: "explode" })).status, 400);
    assert.equal((await post("/api/vacuum/s6", { rooms: ["kitchen"] })).status, 400);
    assert.equal((await post("/api/vacuum/s6", { rooms: [99] })).status, 400);
    assert.equal((await post("/api/vacuum/s6", { setting: "entity_id", value: "x" })).status, 400);
    assert.equal(calls.filter((c) => !c.path.startsWith("roborock/")).length, 0);
    assert.equal((await post("/api/vacuum/s6", { rooms: [21] })).status, 200);
    assert.equal((await post("/api/vacuum/saros", { drive: "forward", ms: 700 })).status, 200);
    assert.deepEqual(calls.filter((c) => c.path === "vacuum/send_command").map((c) => c.body.command), ["app_segment_clean", "app_rc_start", "app_rc_move"]);
  });

  it("serves the map picture, and says when a robot has none", async () => {
    const { app } = make();
    const res = await app.request("/api/vacuum/s6/map", { headers: IN });
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal((await app.request("/api/vacuum/saros/map", { headers: IN })).status, 404);
  });
});
