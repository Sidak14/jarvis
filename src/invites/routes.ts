import { Hono } from "hono";
import { dashboardAccess } from "../access";
import { db } from "../db";
import { sameSite } from "../ui/settings";
import { invitesPage, setTick, totals } from "./guests";

export const invitesRoutes = new Hono();

invitesRoutes.get("/", dashboardAccess, (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(invitesPage(db, new Date()));
});

invitesRoutes.post("/set", dashboardAccess, async (c) => {
  if (!sameSite({ origin: c.req.header("origin"), host: c.req.header("host"), secFetchSite: c.req.header("sec-fetch-site") })) return c.text("Forbidden", 403);
  const body = (await c.req.json().catch(() => null)) as { name?: unknown; field?: unknown; on?: unknown } | null;
  if (!body || typeof body.name !== "string" || typeof body.field !== "string" || typeof body.on !== "boolean") return c.json({ error: "bad request" }, 400);
  if (!setTick(db, body.name, body.field, body.on)) return c.json({ error: "unknown guest or field" }, 400);
  return c.json({ totals: totals(db) });
});
