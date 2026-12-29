// Runs `buzz-agent-host run` as the signed-in person's own background
// service, so a computer that stays on (a Mac mini, a Linux box) hosts their
// agents with no container and no window: a systemd user unit on Linux, a
// launchd agent on macOS. Neither needs root.
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

/** The systemd unit's name, and the data folder's. */
const NAME = "buzz-agent-host";
/** The launchd agent's label. */
const LABEL = "xyz.block.buzz.agent-host";
/** How long the service manager waits before starting a host that stopped. */
const RESTART_SECONDS = 30;

type Env = Readonly<Record<string, string | undefined>>;

/** Where the host keeps its agents when `BUZZ_AGENT_HOST_DATA` names no
 * folder: the person's own data folder, since only a container has `/data`. */
export function dataRoot(env: Env, os: NodeJS.Platform, home: string) {
  if (env.BUZZ_AGENT_HOST_DATA) return env.BUZZ_AGENT_HOST_DATA;
  if (os === "darwin")
    return join(home, "Library", "Application Support", NAME);
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), NAME);
}

/** The host's settings file: `NAME=value` lines such as `BUZZ_RELAY_URL` and
 * the agent tools' credentials, for the service and for commands run by hand. */
export const hostEnvFile = (root: string) => join(root, "host.env");

/** Reads the settings file into `env`. A variable already set wins, so a
 * shell or a container's environment overrides the file. */
export async function loadHostEnv(root: string, env: NodeJS.ProcessEnv) {
  const text = await readFile(hostEnvFile(root), "utf8").catch(() => "");
  for (const [name, value] of Object.entries(parseEnv(text)))
    if (value !== undefined) env[name] ??= value;
}

/** Saves the relay in the settings file: the service starts without the shell
 * that ran `install`. Throws when the file names another one, which the
 * service would use instead. */
async function keepRelay(root: string, relay: string) {
  const path = hostEnvFile(root);
  const text = await readFile(path, "utf8").catch(() => "");
  const saved = parseEnv(text).BUZZ_RELAY_URL;
  if (saved && saved !== relay)
    throw new Error(
      `${path} names the relay ${saved}, not ${relay}. Change it there, or unset BUZZ_RELAY_URL, and run install again`,
    );
  if (!saved) {
    await mkdir(root, { recursive: true });
    const before = text && !text.endsWith("\n") ? `${text}\n` : text;
    await writeFile(path, `${before}BUZZ_RELAY_URL=${relay}\n`, {
      mode: 0o600,
    });
  }
  // Credentials go in this file too, so only its owner reads it, also one
  // they made themself.
  await chmod(path, 0o600);
}

export type ServiceTarget = Readonly<{
  os: NodeJS.Platform;
  home: string;
  uid: number;
  /** `XDG_CONFIG_HOME`, when set. */
  configHome: string | undefined;
  /** The Node that runs the host, and the host's script. */
  node: string;
  script: string;
  root: string;
  /** The `PATH` the agent tools are found on. A service starts with a bare
   * one, without the folders a shell adds. */
  path: string;
}>;

/** One command of the service manager, as a program and its arguments. */
type Command = readonly string[];
export type Service = Readonly<{
  /** The file that defines the service, and its text. */
  file: string;
  text: string;
  /** Starts it now and at every login, replacing a running one. A command
   * marked `optional` may fail: it stops a copy that may not be running. */
  start: readonly Readonly<{ command: Command; optional?: true }>[];
  /** Stops it and keeps it from starting again. */
  stop: readonly Command[];
  /** How to read its output. */
  logs: string;
}>;

/** A systemd value in double quotes, where `%` is its own specifier. */
const quoted = (value: string) =>
  `"${value.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;
/** A command line argument, where systemd also expands `$`. */
const argument = (value: string) => quoted(value).replace(/\$/g, "$$$$");
const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The service that runs the host for `target`'s person, or throws where
 * there is no service manager this can set up. */
export function service(target: ServiceTarget): Service {
  const { node, script, root, path, home } = target;
  for (const value of [node, script, root, path])
    if (/[\n\r\0]/.test(value))
      throw new Error("A path with a line break can't be used in a service");
  if (target.os === "linux") {
    const unit = `${NAME}.service`;
    return {
      file: join(
        target.configHome || join(home, ".config"),
        "systemd",
        "user",
        unit,
      ),
      text: `[Unit]
Description=Buzz agent host

[Service]
ExecStart=${argument(node)} ${argument(script)} run
Environment=${quoted(`BUZZ_AGENT_HOST_DATA=${root}`)}
Environment=${quoted(`PATH=${path}`)}
Restart=always
RestartSec=${RESTART_SECONDS}

[Install]
WantedBy=default.target
`,
      start: [
        { command: ["systemctl", "--user", "daemon-reload"] },
        { command: ["systemctl", "--user", "enable", unit] },
        { command: ["systemctl", "--user", "restart", unit] },
      ],
      stop: [["systemctl", "--user", "disable", "--now", unit]],
      logs: `journalctl --user -u ${NAME}`,
    };
  }
  if (target.os === "darwin") {
    const log = join(root, "logs", "host.log");
    const domain = `gui/${target.uid}`;
    const file = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
    const string = (value: string) => `<string>${xml(value)}</string>`;
    return {
      file,
      text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${string(node)}
    ${string(script)}
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BUZZ_AGENT_HOST_DATA</key>
    ${string(root)}
    <key>PATH</key>
    ${string(path)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>${RESTART_SECONDS}</integer>
  <key>StandardOutPath</key>
  ${string(log)}
  <key>StandardErrorPath</key>
  ${string(log)}
</dict>
</plist>
`,
      start: [
        {
          command: ["launchctl", "bootout", `${domain}/${LABEL}`],
          optional: true,
        },
        { command: ["launchctl", "bootstrap", domain, file] },
      ],
      stop: [["launchctl", "bootout", `${domain}/${LABEL}`]],
      logs: `tail -f ${JSON.stringify(log)}`,
    };
  }
  throw new Error(
    `buzz-agent-host can't set up a service on ${target.os}; start \`buzz-agent-host run\` with your own service manager`,
  );
}

/** Runs one service manager command; rejects when it fails. */
export type RunCommand = (command: Command) => Promise<void>;

/** Writes the service and starts it, now and at every login. Run again, it
 * restarts the host, which is how agents paired since then start. */
export async function install(
  target: ServiceTarget,
  relay: string,
  run: RunCommand,
) {
  const made = service(target);
  await keepRelay(target.root, relay);
  await mkdir(join(target.root, "logs"), { recursive: true });
  await mkdir(dirname(made.file), { recursive: true });
  await writeFile(made.file, made.text);
  for (const { command, optional } of made.start)
    await run(command).catch((error: unknown) => {
      if (!optional) throw error;
    });
  return made;
}

/** Stops the service and removes its file. Agents, keys and settings stay. */
export async function uninstall(target: ServiceTarget, run: RunCommand) {
  const made = service(target);
  // Already stopped, or never started, still leaves a file to remove.
  for (const command of made.stop) await run(command).catch(() => {});
  await rm(made.file, { force: true });
  return made;
}
