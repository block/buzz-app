#!/usr/bin/env node
/** Start ~/.buzz/scripts/codex_activity.py for a Codex thread (provider in env). */
import { spawn } from "node:child_process";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const thread = process.argv[2];
if (!thread || !process.env.BUZZ_CREDENTIAL_PROVIDER) process.exit(0);

const home =
  process.argv[3] ||
  (platform() === "darwin"
    ? join(homedir(), "Library", "Application Support", "Buzz", "codex-home")
    : join(homedir(), ".local", "share", "buzz", "codex-home"));

const script = join(homedir(), ".buzz", "scripts", "codex_activity.py");
const child = spawn(
  "/usr/bin/python3",
  [script],
  {
    env: {
      ...process.env,
      CODEX_THREAD_ID: thread,
      CODEX_HOME: home,
    },
    detached: true,
    stdio: "ignore",
  },
);
child.unref();
process.exit(0);