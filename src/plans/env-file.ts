import fs from "node:fs";

/** Set KEY=value in an env file (replacing the line if there, adding it if not). Written to a temp file first, then moved into place, mode 600. */
export function setEnvValue(file: string, key: string, value: string): void {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
  const next = `${key}=${value}`;
  const at = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (at >= 0) lines[at] = next;
  else {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(next, "");
  }
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, lines.join("\n"), { mode: 0o600 });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}
