// Google Maps for the assistant: how long a drive takes, and what is on the way (with the real detour for each place).
// Uses the Routes API and the Places API (New) with GOOGLE_MAPS_API_KEY. Read-only.

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface RouteInfo {
  minutes: number;
  km: number;
  /** What Google matched each end to (so the owner can hear if it picked the wrong place). */
  from?: string;
  to?: string;
  /** Estimated tolls in AUD for this drive (0 = none), when Google has an estimate. */
  toll?: number;
  /** If the toll roads would be quicker: what they would save, cost, and the hourly rate that works out to. */
  tollAlt?: TollAlt;
}
export interface TollAlt {
  minutesSaved: number;
  toll: number;
  /** Dollars per hour of time saved. */
  perHour: number;
}

/** The toll roads' offer: only when they are really quicker (over a minute) and cost something. */
function tollOffer(free: { seconds: number }, paid: { seconds: number; info: { toll?: number } }): TollAlt | undefined {
  const saved = free.seconds - paid.seconds;
  const toll = paid.info.toll ?? 0;
  if (saved < 60 || toll <= 0) return undefined;
  return { minutesSaved: Math.round(saved / 60), toll, perHour: Math.round((toll / (saved / 3600)) * 100) / 100 };
}
export interface OnTheWay {
  name: string;
  address: string;
  extraMinutes: number;
  extraKm: number;
}

/** What "kind" means to Places: a Places type, so only real places of that sort are returned (not bus stops or petrol stations with the same name). */
export const KINDS: Record<string, { type: string; query: string }> = {
  metro: { type: "subway_station", query: "metro station" },
  train: { type: "train_station", query: "train station" },
  bus: { type: "bus_station", query: "bus station" },
  petrol: { type: "gas_station", query: "petrol station" },
  coffee: { type: "cafe", query: "cafe" },
  food: { type: "restaurant", query: "restaurant" },
  parking: { type: "parking", query: "car park" },
  supermarket: { type: "supermarket", query: "supermarket" },
  chemist: { type: "pharmacy", query: "pharmacy" },
  atm: { type: "atm", query: "atm" },
  toilet: { type: "public_bathroom", query: "public toilet" },
  icecream: { type: "ice_cream_shop", query: "ice cream" },
  // Anything else by name (Baskin Robbins, Bunnings, a particular cafe): no type filter, the name is the search.
  other: { type: "", query: "" },
};
export const MAP_KINDS = Object.keys(KINDS);

/**
 * Every place the owner names is looked up with a preference for this box and must END UP inside it, so "Castle Hill" is the one in
 * Sydney and a place in Queensland is refused. It covers Greater Sydney (Hawkesbury and Penrith in the north-west, the Blue Mountains foothills, Sutherland and the
 * Royal National Park in the south) plus about 20 km all round. A place outside it is not found, and the assistant says so.
 */
export const SYDNEY_BOUNDS = { low: { latitude: -34.4, longitude: 150.3 }, high: { latitude: -33.2, longitude: 151.6 } };

const seconds = (d: unknown) => (typeof d === "string" && /^\d+(\.\d+)?s$/.test(d) ? Number.parseFloat(d) : null);

export function createMaps(opts: { apiKey: string; fetchFn?: FetchFn }) {
  const fetchFn = opts.fetchFn ?? fetch;
  async function post(url: string, body: unknown, mask: string): Promise<Record<string, unknown>> {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": opts.apiKey, "X-Goog-FieldMask": mask },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google Maps answered ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }
  const waypoint = (w: string | { lat: number; lng: number }) => (typeof w === "string" ? { address: w } : { location: { latLng: { latitude: w.lat, longitude: w.lng } } });

  /** A place name or address -> coordinates inside the Sydney box. Remembered for an hour (saved places do not move). */
  const found = new Map<string, { at: number; where: { lat: number; lng: number; label: string } }>();
  const inBox = (l: { latitude: number; longitude: number }) =>
    l.latitude >= SYDNEY_BOUNDS.low.latitude && l.latitude <= SYDNEY_BOUNDS.high.latitude && l.longitude >= SYDNEY_BOUNDS.low.longitude && l.longitude <= SYDNEY_BOUNDS.high.longitude;
  async function inSydney(text: string): Promise<{ lat: number; lng: number; label: string }> {
    const key = text.toLowerCase().trim();
    const coords = /^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/.exec(key);
    if (coords) {
      const where = { lat: Number(coords[1]), lng: Number(coords[2]), label: "your location" };
      if (!inBox({ latitude: where.lat, longitude: where.lng })) throw new Error("your location isn't in the Sydney area");
      return where;
    }
    const hit = found.get(key);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.where;
    // A bias (not a restriction) finds street addresses properly; then only a result inside the box is accepted.
    const data = await post("https://places.googleapis.com/v1/places:searchText", { textQuery: text, locationBias: { rectangle: SYDNEY_BOUNDS }, maxResultCount: 5, regionCode: "AU" }, "places.location,places.displayName,places.formattedAddress");
    const list = (data.places as { location?: { latitude: number; longitude: number }; displayName?: { text?: string }; formattedAddress?: string }[] | undefined) ?? [];
    const p = list.find((x) => x.location && inBox(x.location));
    if (!p?.location) throw new Error(`"${text.slice(0, 60)}" isn't in the Sydney area`);
    const where = { lat: p.location.latitude, lng: p.location.longitude, label: [p.displayName?.text, p.formattedAddress].filter(Boolean).join(", ").replace(/, Australia$/, "").slice(0, 100) };
    found.set(key, { at: Date.now(), where });
    return where;
  }

  async function drive(from: string, to: string, via?: { lat: number; lng: number }, polyline = false, when?: { departAt?: Date; model?: "BEST_GUESS" | "PESSIMISTIC" | "OPTIMISTIC"; withTolls?: boolean }) {
    // Traffic for a time in the future is predicted by Google from past traffic; a time that has passed means "now".
    const depart = when?.departAt && when.departAt.getTime() > Date.now() + 20_000 ? when.departAt : null;
    const [start, end] = await Promise.all([inSydney(from), inSydney(to)]);
    const data = await post(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        origin: waypoint(start),
        destination: waypoint(end),
        ...(via ? { intermediates: [waypoint(via)] } : {}),
        travelMode: "DRIVE",
        extraComputations: ["TOLLS"],
        // Toll roads are avoided unless the caller asks for them (the owner usually goes without).
        ...(when?.withTolls ? {} : { routeModifiers: { avoidTolls: true } }),
        // A traffic model (how pessimistic to be about a future time) is only accepted with the "optimal" preference.
        routingPreference: depart ? "TRAFFIC_AWARE_OPTIMAL" : "TRAFFIC_AWARE",
        ...(depart ? { departureTime: depart.toISOString(), trafficModel: when?.model ?? "BEST_GUESS" } : {}),
      },
      `routes.duration,routes.distanceMeters,routes.travelAdvisory.tollInfo${polyline ? ",routes.polyline.encodedPolyline" : ""}`,
    );
    const r = (data.routes as { duration?: string; distanceMeters?: number; polyline?: { encodedPolyline?: string }; travelAdvisory?: { tollInfo?: { estimatedPrice?: { currencyCode?: string; units?: string; nanos?: number }[] } } }[] | undefined)?.[0];
    const price = r?.travelAdvisory?.tollInfo?.estimatedPrice?.find((p) => p.currencyCode === "AUD");
    const toll = price ? Math.round((Number(price.units ?? 0) + (price.nanos ?? 0) / 1e9) * 100) / 100 : 0;
    const secs = seconds(r?.duration);
    if (!r || secs === null) throw new Error("no route found");
    return { info: { minutes: Math.round(secs / 60), km: Math.round(((r.distanceMeters ?? 0) / 1000) * 10) / 10, from: start.label, to: end.label, toll } as RouteInfo, seconds: secs, meters: r.distanceMeters ?? 0, polyline: r.polyline?.encodedPolyline };
  }

  return {
    /** What is near a point: the closest named place and its address, so "you're near X" can be said. */
    async whereIs(lat: number, lng: number): Promise<string> {
      const data = await post(
        "https://places.googleapis.com/v1/places:searchNearby",
        { maxResultCount: 1, rankPreference: "DISTANCE", locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius: 300 } } },
        "places.displayName,places.formattedAddress",
      ).catch(() => ({}) as Record<string, unknown>);
      const p = (data.places as { displayName?: { text?: string }; formattedAddress?: string }[] | undefined)?.[0];
      return p ? [p.displayName?.text, p.formattedAddress].filter(Boolean).join(", ").replace(/, Australia$/, "") : "";
    },

    /** The drive now, or as predicted for leaving at `departAt`. Toll-free unless `withTolls`; with `tollAlt` when the tolls would be quicker. */
    async route(from: string, to: string, departAt?: Date, withTolls = false): Promise<RouteInfo> {
      if (withTolls) return (await drive(from, to, undefined, false, { departAt, withTolls: true })).info;
      const [free, paid] = await Promise.all([drive(from, to, undefined, false, { departAt }), drive(from, to, undefined, false, { departAt, withTolls: true }).catch(() => null)]);
      const tollAlt = paid ? tollOffer(free, paid) : undefined;
      return { ...free.info, ...(tollAlt ? { tollAlt } : {}) };
    },

    /**
     * When to leave to ARRIVE at `arriveAt`. The trip takes longer or shorter depending on traffic at the time you leave, so
     * this does not just subtract today's drive time: it guesses a time, asks Google how long the drive will take then, and
     * adjusts until the leave time and the drive time agree. Also gives the longer time to allow if traffic is bad.
     */
    async leaveBy(from: string, to: string, arriveAt: Date, now: Date = new Date(), opts: { via?: string; withTolls?: boolean } = {}): Promise<{ leaveAt: Date; minutes: number; km: number; busyLeaveAt: Date; busyMinutes: number; leaveNow: boolean; tollAlt?: TollAlt; toll: number }> {
      const stop = opts.via ? await inSydney(opts.via) : undefined;
      const go = (extra: { departAt?: Date; model?: "PESSIMISTIC" } = {}) => drive(from, to, stop, false, { ...extra, withTolls: opts.withTolls });
      const secs = (await go()).seconds;
      let leave = new Date(arriveAt.getTime() - secs * 1000);
      let last = { seconds: secs, meters: 0, toll: 0 };
      for (let i = 0; i < 4; i++) {
        const r = await go({ departAt: leave });
        last = { seconds: r.seconds, meters: r.meters, toll: r.info.toll ?? 0 };
        const next = new Date(arriveAt.getTime() - r.seconds * 1000);
        const settled = Math.abs(next.getTime() - leave.getTime()) < 60_000;
        leave = next;
        if (settled) break;
      }
      const busy = await go({ departAt: leave, model: "PESSIMISTIC" });
      // What the toll roads would do for the same trip at that time.
      const paid = opts.withTolls ? null : await drive(from, to, stop, false, { departAt: leave, withTolls: true }).catch(() => null);
      return {
        leaveAt: leave,
        minutes: Math.round(last.seconds / 60),
        km: Math.round((last.meters / 1000) * 10) / 10,
        busyLeaveAt: new Date(arriveAt.getTime() - busy.seconds * 1000),
        busyMinutes: Math.round(busy.seconds / 60),
        leaveNow: leave.getTime() <= now.getTime(),
        toll: last.toll,
        ...(paid && tollOffer(last, paid) ? { tollAlt: tollOffer(last, paid) } : {}),
      };
    },

    /** Places of one kind along the drive from `from` to `to`, each with the extra time and distance to stop there, least detour first. */
    async onTheWay(from: string, to: string, kind: string, extra?: string, departAt?: Date, stage?: (s: "searching" | "detours") => void): Promise<{ direct: RouteInfo; places: OnTheWay[] }> {
      const k = KINDS[kind];
      if (!k) throw new Error(`kind must be one of ${MAP_KINDS.join(", ")}`);
      if (kind === "other" && !extra) throw new Error("kind 'other' needs a name to look for");
      const direct = await drive(from, to, undefined, true, { departAt });
      if (!direct.polyline) throw new Error("no route shape");
      stage?.("searching");
      const found = await post(
        "https://places.googleapis.com/v1/places:searchText",
        { textQuery: [extra, k.query].filter(Boolean).join(" ") || kind, ...(k.type ? { includedType: k.type, strictTypeFiltering: true } : {}), searchAlongRouteParameters: { polyline: { encodedPolyline: direct.polyline } } },
        "places.displayName,places.formattedAddress,places.location",
      );
      const candidates = ((found.places as { displayName?: { text?: string }; formattedAddress?: string; location?: { latitude: number; longitude: number } }[] | undefined) ?? []).slice(0, 8);
      stage?.("detours");
      const withDetour = await Promise.all(
        candidates.map(async (p) => {
          if (!p.location) return null;
          try {
            const via = await drive(from, to, { lat: p.location.latitude, lng: p.location.longitude }, false, { departAt });
            return {
              name: p.displayName?.text ?? "Unnamed",
              address: p.formattedAddress ?? "",
              extraMinutes: Math.max(0, Math.round((via.seconds - direct.seconds) / 60)),
              extraKm: Math.max(0, Math.round(((via.meters - direct.meters) / 1000) * 10) / 10),
            };
          } catch {
            return null;
          }
        }),
      );
      const places = withDetour.filter((p): p is OnTheWay => p !== null).sort((a, b) => a.extraMinutes - b.extraMinutes || a.extraKm - b.extraKm);
      return { direct: direct.info, places: places.slice(0, 5) };
    },
  };
}
export type Maps = ReturnType<typeof createMaps>;
