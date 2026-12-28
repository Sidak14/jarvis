import { z } from "zod";

// Use public suburb coordinates, never a resident's address, phone or browser location.
// https://open-meteo.com/en/docs — weather_code is the WMO condition, not a rain probability.
export const HOME_LOCATION = { name: "Tallawong", lat: -33.69, lon: 150.90, zone: "Australia/Sydney" } as const;

const variables = "weather_code,temperature_2m,cloud_cover,precipitation,uv_index";
const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
  latitude: String(HOME_LOCATION.lat), longitude: String(HOME_LOCATION.lon), timezone: HOME_LOCATION.zone,
  current: variables, hourly: variables, forecast_days: "7",
  daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
});

const percent = z.number().min(0).max(100);
const code = z.number().int().min(0).max(99);
const sample = z.object({
  time: z.iso.datetime({ local: true }), weather_code: code, temperature_2m: z.number(),
  cloud_cover: percent, precipitation: z.number().nonnegative(), uv_index: z.number().nullable(),
});
const response = z.object({
  current: sample,
  hourly: z.object({
    time: z.array(z.string()), weather_code: z.array(code.nullable()), temperature_2m: z.array(z.number().nullable()),
    cloud_cover: z.array(percent.nullable()), precipitation: z.array(z.number().nullable()), uv_index: z.array(z.number().nullable()),
  }),
  daily: z.object({
    time: z.array(z.iso.date()).min(1).max(7), weather_code: z.array(code.nullable()),
    temperature_2m_max: z.array(z.number().nullable()), temperature_2m_min: z.array(z.number().nullable()),
    precipitation_probability_max: z.array(percent.nullable()),
  }),
});

function conditions(s: z.infer<typeof sample>) {
  return { code: s.weather_code, temp: s.temperature_2m, cloud: s.cloud_cover, rain: s.precipitation, uv: s.uv_index };
}

export function parseWeather(data: unknown) {
  const { current, hourly, daily } = response.parse(data);
  const today = current.time.slice(0, 10);
  if (daily.time[0] !== today) throw new Error("Forecast and conditions disagree on the local day");
  const hours: Record<string, ReturnType<typeof conditions>> = {};
  hourly.time.forEach((time, i) => {
    if (time.slice(0, 10) !== today) return;
    const hour = sample.safeParse({
      time, weather_code: hourly.weather_code[i], temperature_2m: hourly.temperature_2m[i],
      cloud_cover: hourly.cloud_cover[i], precipitation: hourly.precipitation[i], uv_index: hourly.uv_index[i],
    });
    if (hour.success) hours[time.slice(11, 13)] = conditions(hour.data);
  });
  const days = daily.time.map((date, i) => ({
    date, code: daily.weather_code[i] ?? null, high: daily.temperature_2m_max[i] ?? null,
    low: daily.temperature_2m_min[i] ?? null, chance: daily.precipitation_probability_max[i] ?? null,
  }));
  return { time: current.time, current: conditions(current), hours, days };
}

async function requestWeather() {
  const result = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!result.ok) throw new Error("Weather provider unavailable");
  return parseWeather(await result.json());
}

export type Forecast = ReturnType<typeof parseWeather> & { stale: boolean };
const sydney = new Intl.DateTimeFormat("en-CA", { timeZone: HOME_LOCATION.zone, year: "numeric", month: "2-digit", day: "2-digit" });

// One shared request across the tabs and devices. Never present yesterday as today.
export function weatherFeed(load = requestWeather, now = Date.now) {
  let saved: { at: number; data: ReturnType<typeof parseWeather> } | undefined;
  let pending: Promise<Forecast> | undefined;
  let retryAfter = 0;
  return async (): Promise<Forecast> => {
    const at = now();
    const today = sydney.format(at);
    if (saved && saved.data.days[0].date !== today) saved = undefined;
    if (saved && at - saved.at < 15 * 60_000) return { ...saved.data, stale: false };
    if (pending) return pending;
    function fallback() {
      if (saved && at - saved.at < 2 * 60 * 60_000) return { ...saved.data, stale: true };
      throw new Error("Forecast unavailable");
    }
    if (at < retryAfter) return fallback();
    pending = load().then((data) => {
      if (data.days[0].date !== sydney.format(now())) throw new Error("Outdated forecast");
      saved = { at, data };
      return { ...data, stale: false };
    }).catch(() => {
      retryAfter = at + 60_000;
      return fallback();
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
