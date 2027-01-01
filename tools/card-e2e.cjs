// The card filler in real Chrome, with a throwaway profile, a fake card and fake shops:   npx tsc && node tools/card-e2e.cjs
const { spawn, execFileSync } = require("node:child_process");
const assert = require("node:assert/strict"), fs = require("node:fs"), https = require("node:https"), os = require("node:os"), path = require("node:path");
const ROOT = path.resolve(__dirname, ".."), dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-e2e-")), profile = path.join(dir, "profile");
Object.assign(process.env, { HOME: dir, JARVIS_PAY_DIR: path.join(dir, "pay"), DB_PATH: path.join(dir, "t.db") });
const { ask } = require(path.join(ROOT, "dist/card/bridge.js")), store = require(path.join(ROOT, "dist/card/store.js")), pur = require(path.join(ROOT, "dist/card/purchases.js"));
const db = new (require("better-sqlite3"))(process.env.DB_PATH);
pur.createCardTables(db);
store.saveCard({ number: "4242424242424242", month: "04", year: "2031", cvc: "123", name: "Test Person" });
fs.mkdirSync(profile, { recursive: true });
execFileSync(process.execPath, [path.join(ROOT, "dist/card/cli.js"), "install", path.join(ROOT, "extension/card-filler"), profile]);
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`], { stdio: "ignore" });
const box = '<input name="cardnumber" autocomplete="cc-number"><input name="exp-date" placeholder="MM / YY"><input name="cvc">';
const pages = {
  "shop.test/stripe": '<p>Total $23.50</p><iframe src="https://ads.evil.test/box" width=400 height=100></iframe><iframe src="https://js.stripe.com/box" width=400 height=100></iframe>',
  "shop.test/plain": '<p>Total: $1,023.50</p><label>Name on card<input id=n></label><label>Card number<input id=a></label><select name="expMonth"><option value="">MM<option value=3>03<option value=4>04</select><select name="expYear"><option>2030<option>2031</select><input id=c placeholder="CVV"><input name="email"><input autocomplete="cc-number" style="position:absolute;opacity:0">',
  "shop.test/evil": '<p>Total $23.50</p><iframe src="https://ads.evil.test/box" width=400 height=100></iframe>',
  "shop.test.evil.test/plain": `<p>Total $23.50</p>${box}`,
  "ads.evil.test/box": box, "js.stripe.com/box": box,
};
const server = https.createServer({ key: fs.readFileSync(`${dir}/k.pem`), cert: fs.readFileSync(`${dir}/c.pem`) }, (q, r) => (r.setHeader("content-type", "text/html"), r.end(pages[q.headers.host + q.url] || "")));
let chrome;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  chrome = spawn("google-chrome", ["--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--ignore-certificate-errors", "--no-first-run", "--password-store=basic", `--user-data-dir=${profile}`, `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: true });
  let n = 0, buf = ""; const calls = new Map();
  chrome.stdio[4].on("data", (d) => { buf += d; const all = buf.split("\0"); buf = all.pop(); for (const s of all) { const m = JSON.parse(s); calls.get(m.id)?.(m); } });
  const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++n; calls.set(id, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0"); });
  const { id } = await cdp("Extensions.loadUnpacked", { path: path.join(dir, ".local/share/jarvis-card-filler/extension") });
  console.log("extension loaded:", id);
  for (let i = 0; i < 40 && !(await ask({ op: "ping" }, 1000)).ok; i++) await wait(250);
  assert.ok((await ask({ op: "ping" })).ok, "the filling program is up");
  assert.equal(fs.statSync(store.socketPath()).mode & 0o777, 0o600);

  let target;
  const go = async (url) => { if (target) await cdp("Target.closeTarget", { targetId: target }); target = (await cdp("Target.createTarget", { url: `https://${url}` })).targetId; await wait(1200); };
  const read = async (match) => { // every value in the frame or page whose address matches
    for (const t of (await cdp("Target.getTargets", { filter: [{}] })).targetInfos.filter((t) => t.url.includes(match))) {
      const { sessionId } = await cdp("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      return (await cdp("Runtime.evaluate", { expression: "[...document.querySelectorAll('input,select')].map(e=>e.value+(getComputedStyle(e).webkitTextSecurity==='disc'?'*':'')).join('|')", returnByValue: true }, sessionId)).result.value;
    }
  };
  const approve = (shown, page = "shop.test") => pur.addPurchase(db, { shop: "shop.test", page_host: page, items: "x", total_cents: 2350, shown }, new Date());
  const fill = (shown, page) => ask({ op: "fill", id: approve(shown, page) });
  const check = (name, ok, got) => { assert.ok(ok, `${name}: ${JSON.stringify(got)}`); console.log("ok  ", name); };

  await go("shop.test/stripe");
  let r = await fill("99.00"); check("a total that isn't on the page is refused", /total 99.00/.test(r.error), r);
  const a = approve("23.50"); r = await ask({ op: "fill", id: a });
  check("fills a payment company's frame", r.ok && r.filled.length === 3, r);
  check("the reply has no card details", !/4242|123/.test(JSON.stringify(r)), r);
  let v = await read("js.stripe.com"); check("the right values, shown as dots", v === "4242424242424242*|04/31*|123*", v);
  v = await read("ads.evil.test"); check("the advert's frame got nothing", v === "||", v);
  r = await ask({ op: "fill", id: a }); check("the same approval doesn't work twice", /no fresh approval/.test(r.error), r);
  await ask({ op: "clear" }); v = await read("js.stripe.com"); check("clearing empties the boxes", v === "*|*|*", v);
  await go("shop.test/plain"); r = await fill("1023.50"); v = await read("shop.test/plain");
  check("fills an ordinary form with lists, not the hidden box", v === "Test Person*|4242424242424242*|4*|2031*|123*||", { r, v });
  await go("shop.test/evil"); r = await fill("23.50"); check("card boxes of an unknown company are refused", /ads.evil.test/.test(r.error), r);
  await go("shop.test.evil.test/plain"); r = await fill("23.50"); check("a look-alike address is refused", /no open tab/.test(r.error), r);
  fs.rmSync(store.cardPath()); await go("shop.test/stripe"); r = await fill("23.50"); check("without a saved card nothing is filled", /no card is saved/.test(r.error), r);
  console.log("ALL OK");
})().catch((e) => (console.error("FAILED", e.message), (process.exitCode = 1))).finally(async () => { server.close(); server.closeAllConnections(); try { process.kill(-chrome.pid); } catch {} await wait(800); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(); });
