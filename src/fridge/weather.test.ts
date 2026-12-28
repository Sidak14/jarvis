import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWeather, weatherFeed } from "./weather";

const sample = {
  current: { time: "2026-12-28T16:00", weather_code: 95, temperature_2m: 24.1, cloud_cover: 99, precipitation: 4, uv_index: 1 },
  hourly: {
    time: ["2026-12-28T09:00", "2026-12-28T10:00", "2026-12-29T09:00"],
    weather_code: [0, null, 61], temperature_2m: [21, 22, 20], cloud_cover: [0, 80, 90],
    precipitation: [0, null, 2], uv_index: [7, null, 4],
  },
  daily: {
    time: ["2026-12-28", "2026-12-29"], weather_code: [95, 61],
    temperature_2m_max: [32, 28], temperature_2m_min: [15, 19], precipitation_probability_max: [88, null],
  },
};

describe("Tallawong forecast", () => {
  it("keeps current storms, hourly preview and daily extremes distinct", () => {
    const data = parseWeather(sample);
    assert.deepEqual(data.current, { code: 95, temp: 24.1, cloud: 99, rain: 4, uv: 1 });
    assert.deepEqual(data.hours, { "09": { code: 0, temp: 21, cloud: 0, rain: 0, uv: 7 } });
    assert.deepEqual(data.days[0], { date: "2026-12-28", code: 95, high: 32, low: 15, chance: 88 });
    assert.equal(data.days[1].chance, null);
  });

  it("rejects invalid probabilities and mismatched days", () => {
    assert.throws(() => parseWeather({ ...sample, daily: { ...sample.daily, precipitation_probability_max: [110] } }));
    assert.throws(() => parseWeather({ ...sample, daily: { ...sample.daily, time: ["2026-12-27"] } }));
  });

  it("shares requests and flags stale data before dropping it after two hours", async () => {
    let now = Date.parse("2026-12-28T16:00:00+11:00");
    let calls = 0;
    const get = weatherFeed(async () => {
      if (++calls > 1) throw new Error("offline");
      return parseWeather(sample);
    }, () => now);
    await Promise.all([get(), get()]);
    now += 14 * 60000;
    assert.equal((await get()).stale, false);
    assert.equal(calls, 1);
    now += 60000;
    assert.equal((await get()).stale, true);
    assert.equal((await get()).stale, true);
    assert.equal(calls, 2);
    now += 105 * 60000;
    await assert.rejects(get(), /unavailable/);
  });

  it("invalidates the cache at Sydney midnight even if the provider still returns yesterday", async () => {
    let now = Date.parse("2026-12-28T23:59:00+11:00");
    const get = weatherFeed(async () => parseWeather(sample), () => now);
    await get();
    now += 60000;
    await assert.rejects(get(), /unavailable/);
  });
});
