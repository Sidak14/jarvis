// Run by Claude Code before every browser tool of a look-only Marketplace job (a PreToolUse hook, see browse.ts). The browser is
// signed in as the owner, so which pages a job may open is decided here, in code: public listings, and the owner's Marketplace chats
// only for a job started by someone who has proved to be the owner.   node browse-guard.js <public|chats>   (hook JSON on stdin)

export function mayOpen(url: unknown, chats: boolean): boolean {
  if (url === "about:blank") return true;
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return false; // "back", "forward" and anything odd
  }
  if (u.protocol !== "https:" || u.port || u.username || !/^(www\.|web\.|m\.)?facebook\.com$/.test(u.hostname)) return false;
  const path = u.pathname.replace(/\/+$/, "");
  if (/[%\\]|\/\./.test(path)) return false;
  if (/^\/marketplace\/item\/\d+$/.test(path)) return true;
  if (/^\/marketplace\/(you|inbox|t|create|selling|buying|notifications|profile|seller_hub)(\/|$)/i.test(path)) return chats && /^\/marketplace\/(inbox|t\/\d+)$/.test(path);
  if (/^\/marketplace(\/[\w.-]+){0,3}$/.test(path)) return true;
  return chats && /^\/messages\/t\/\d+$/.test(path);
}

if (require.main === module) {
  let raw = "";
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      const input = (JSON.parse(raw) as { tool_name: string; tool_input?: Record<string, unknown> });
      const needsUrl = input.tool_name.endsWith("__navigate");
      const url = input.tool_input?.url;
      if ((needsUrl || url !== undefined) && !mayOpen(url, process.argv[2] === "chats")) throw new Error("that page is not open to this job");
      process.exit(0);
    } catch (err) {
      process.stderr.write(`Refused: ${(err as Error).message}. Only Marketplace ${process.argv[2] === "chats" ? "listings and chats" : "searches and listings"} can be opened, by full https address.`);
      process.exit(2); // 2 = refuse the tool
    }
  });
}
