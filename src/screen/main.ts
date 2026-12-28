import path from "node:path";
import { config, ROOT } from "../config";
import { accessChecker } from "./access";
import { createScreenServer } from "./server";

// Its own small service (linux/systemd/screen-web.service), so the screen still opens when Jarvis itself is down.
if (!config.SCREEN_URL || !config.SCREEN_ACCESS_TEAM || !config.SCREEN_ACCESS_AUD) {
  console.error("[screen] set SCREEN_URL, SCREEN_ACCESS_TEAM and SCREEN_ACCESS_AUD in .env (linux/README.md)");
  process.exit(1);
}
createScreenServer({
  origin: new URL(config.SCREEN_URL).origin,
  checkLogin: accessChecker({ team: config.SCREEN_ACCESS_TEAM, aud: config.SCREEN_ACCESS_AUD }),
  vncPort: 5900,
  publicDir: path.join(ROOT, "public", "screen"),
  novncDir: path.join(ROOT, "node_modules", "@novnc", "novnc"),
  log: (m) => console.log(m),
}).listen(config.SCREEN_PORT, "127.0.0.1", () => console.log(`[screen] listening on 127.0.0.1:${config.SCREEN_PORT}`));
