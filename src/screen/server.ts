import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { CheckLogin } from "./access";

// This computer's screen as a web page with a keyboard button for phones (noVNC). It joins the browser's WebSocket to x11vnc on this computer.
// Listens on 127.0.0.1 only; the Cloudflare tunnel brings the owner here. Every request must carry a valid Access login and be for our own
// hostname, and the WebSocket must come from our own page (a page on another site could otherwise open it with my cookies).

const TYPES: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8" };

export interface ScreenDeps {
  /** "https://server.example.com" */
  origin: string;
  checkLogin: CheckLogin;
  vncPort: number;
  publicDir: string;
  novncDir: string;
  log?: (m: string) => void;
}

export function createScreenServer(deps: ScreenDeps): http.Server {
  const host = new URL(deps.origin).host;
  const log = deps.log ?? (() => {});
  const pages: Record<string, string> = { "/": "screen.html", "/screen.js": "screen.js", "/screen.css": "screen.css" };
  const allowed = async (req: http.IncomingMessage) => req.headers.host === host && (await deps.checkLogin(req.headers["cf-access-jwt-assertion"] as string | undefined));

  /** The file for an address: our three, or a .js file of noVNC's core or vendor folder. Nothing else. */
  function fileFor(pathname: string): string | null {
    if (pathname === "/" || pathname === "/screen.js" || pathname === "/screen.css") return path.join(deps.publicDir, pages[pathname]);
    const m = /^\/novnc\/((?:core|vendor)\/[A-Za-z0-9_./-]+\.js)$/.exec(pathname);
    return m && !m[1].includes("..") ? path.join(deps.novncDir, m[1]) : null;
  }

  const server = http.createServer(async (req, res) => {
    const end = (status: number, text: string) => res.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store" }).end(text);
    if (!(await allowed(req))) return end(403, "Forbidden");
    if (req.method !== "GET") return end(405, "Not allowed");
    const file = fileFor(new URL(req.url ?? "/", deps.origin).pathname);
    if (!file || !fs.existsSync(file)) return end(404, "Not found");
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ${deps.origin.replace(/^http/, "ws")}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    });
    fs.createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => {});
    const ok = new URL(req.url ?? "/", deps.origin).pathname === "/ws" && req.headers.origin === deps.origin && (await allowed(req));
    if (!ok) {
      log("[screen] refused a connection");
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      log("[screen] opened");
      const vnc = net.connect(deps.vncPort, "127.0.0.1");
      vnc.setNoDelay(true);
      // A slow phone must not make this computer hold the whole screen's history in memory.
      vnc.on("data", (d) => {
        ws.send(d, () => ws.bufferedAmount < 1_000_000 && vnc.resume());
        if (ws.bufferedAmount > 4_000_000) vnc.pause();
      });
      vnc.on("close", () => ws.close());
      vnc.on("error", () => ws.close(1011, "The screen isn't answering"));
      ws.on("message", (d) => vnc.write(d as Buffer));
      // Phones vanish without saying goodbye.
      let alive = true;
      ws.on("pong", () => (alive = true));
      const beat = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, 30_000);
      ws.on("error", () => {});
      ws.on("close", () => {
        clearInterval(beat);
        vnc.destroy();
        log("[screen] closed");
      });
    });
  });
  return server;
}
