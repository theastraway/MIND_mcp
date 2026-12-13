/**
 * X-MIND-Client: tells MIND which integration made an API call (integration scoreboard).
 * Every @astramindapp package sends `@astramindapp/<name>@<version>`; MIND counts calls and
 * distinct users per integration from it. It carries no user data.
 */
import fs from "node:fs";
import path from "node:path";

export const MIND_CLIENT_HEADER = "X-MIND-Client";

function readVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

export const MIND_CLIENT = `@astramindapp/mcp-server@${readVersion()}`;
