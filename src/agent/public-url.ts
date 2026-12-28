import dns from "node:dns/promises";
import net from "node:net";

// Is a web address a page anyone on the internet can read? A caller who has not given the passphrase may have public pages read to
// them, but must not reach this computer, the home network or the tailnet through that.

const blocked = new net.BlockList();
for (const [ip, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) blocked.addSubnet(ip, bits, "ipv4");
const publicIp = (ip: string, family: number) => (family === 4 ? !blocked.check(ip, "ipv4") : /^[23]/i.test(ip)); // IPv6: only global addresses (2000::/3)

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const lookupAll: Lookup = (host) => dns.lookup(host, { all: true });

export async function isPublicUrl(url: unknown, lookup: Lookup = lookupAll): Promise<boolean> {
  try {
    const u = new URL(String(url));
    if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return false;
    const host = u.hostname.replace(/\.$/, "");
    if (!host.includes(".") || net.isIP(host)) return false;
    const found = await lookup(host);
    return found.length > 0 && found.every((a) => publicIp(a.address, a.family));
  } catch {
    return false;
  }
}
