import type Database from "better-sqlite3";
import type { WebhookHandler } from "../webhooks";
import { applyDriving, applyLocation, applyPosition, parseDriving, parseLocation, parsePosition, type PersonKey } from "./store";

/** POST /webhook/location/<me|mom> with {"kind": "location", "place": "home|work|gym", "event": "enter|leave"}. */
export function createLocationWebhook(opts: { db: Database.Database; person: PersonKey; now?: () => Date; onArriveHome?: () => void; onLeaveHome?: () => void; onEvent?: (trigger: string) => void }): WebhookHandler {
  return ({ body, rawText, log }) => {
    const pos = parsePosition(body);
    if (pos) {
      applyPosition(opts.db, opts.person, pos, (opts.now ?? (() => new Date()))());
      log(`${opts.person} sent a position`); // the coordinates are never logged
      return { status: 202, body: { ok: true } };
    }
    const car = parseDriving(body);
    if (car) {
      applyDriving(opts.db, opts.person, car.driving, (opts.now ?? (() => new Date()))());
      log(`${opts.person} ${car.driving ? "started" : "stopped"} driving`);
      if (car.driving) opts.onEvent?.(`${opts.person}:driving`);
      return { status: 202, body: { ok: true, driving: car.driving } };
    }
    const report = parseLocation(body);
    if (!report) {
      log(`not a location report: ${rawText.slice(0, 200)}`);
      return { status: 400, body: { error: 'send {"kind": "location", "place": "home|work|gym", "event": "enter|leave"} or {"kind": "driving", "event": "start|stop"} or {"kind": "position", "lat": 0, "lng": 0}' } };
    }
    const where = applyLocation(opts.db, opts.person, report, (opts.now ?? (() => new Date()))());
    log(`${opts.person} ${report.event} ${report.place}: now ${where}`);
    opts.onEvent?.(`${opts.person}:${report.event}:${report.place}`);
    if (report.place === "home") (report.event === "enter" ? opts.onArriveHome : opts.onLeaveHome)?.();
    return { status: 202, body: { ok: true, location: where } };
  };
}
