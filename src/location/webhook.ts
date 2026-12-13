import type Database from "better-sqlite3";
import type { WebhookHandler } from "../webhooks";
import { applyDriving, applyLocation, parseDriving, parseLocation, type PersonKey } from "./store";

/** POST /webhook/location/<me|mom> with {"kind": "location", "place": "home|work|gym", "event": "enter|leave"}. */
export function createLocationWebhook(opts: { db: Database.Database; person: PersonKey; now?: () => Date; onArriveHome?: () => void; onLeaveHome?: () => void }): WebhookHandler {
  return ({ body, rawText, log }) => {
    const car = parseDriving(body);
    if (car) {
      applyDriving(opts.db, opts.person, car.driving, (opts.now ?? (() => new Date()))());
      log(`${opts.person} ${car.driving ? "started" : "stopped"} driving`);
      return { status: 202, body: { ok: true, driving: car.driving } };
    }
    const report = parseLocation(body);
    if (!report) {
      log(`not a location report: ${rawText.slice(0, 200)}`);
      return { status: 400, body: { error: 'send {"kind": "location", "place": "home|work|gym", "event": "enter|leave"} or {"kind": "driving", "event": "start|stop"}' } };
    }
    const where = applyLocation(opts.db, opts.person, report, (opts.now ?? (() => new Date()))());
    log(`${opts.person} ${report.event} ${report.place}: now ${where}`);
    if (report.place === "home") (report.event === "enter" ? opts.onArriveHome : opts.onLeaveHome)?.();
    return { status: 202, body: { ok: true, location: where } };
  };
}
