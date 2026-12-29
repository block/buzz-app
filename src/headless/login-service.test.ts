import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  dataRoot,
  hostEnvFile,
  install,
  loadHostEnv,
  type ServiceTarget,
  uninstall,
} from "./login-service";

const temp = () => mkdtemp(join(tmpdir(), "login-service-"));
const target = async (
  os: NodeJS.Platform,
  changes: Partial<ServiceTarget> = {},
): Promise<ServiceTarget> => {
  const home = await temp();
  return {
    os,
    home,
    uid: 501,
    configHome: undefined,
    node: "/opt/node/bin/node",
    script: "/opt/buzz/buzz-agent-host.mjs",
    root: join(home, "data"),
    path: "/opt/tools/bin:/usr/bin",
    ...changes,
  };
};
/** A service manager that records its commands and fails the ones named. */
const manager = (failing: readonly string[] = []) => {
  const ran: string[] = [];
  return {
    ran,
    run: async (command: readonly string[]) => {
      ran.push(command.join(" "));
      if (failing.includes(command[1] ?? "")) throw new Error("failed");
    },
  };
};

it("keeps agents in the person's own data folder unless one is named", () => {
  expect(dataRoot({}, "linux", "/home/ada")).toBe(
    "/home/ada/.local/share/buzz-agent-host",
  );
  expect(dataRoot({ XDG_DATA_HOME: "/data/ada" }, "linux", "/home/ada")).toBe(
    "/data/ada/buzz-agent-host",
  );
  expect(dataRoot({}, "darwin", "/Users/ada")).toBe(
    "/Users/ada/Library/Application Support/buzz-agent-host",
  );
  expect(dataRoot({ BUZZ_AGENT_HOST_DATA: "/data" }, "darwin", "/x")).toBe(
    "/data",
  );
});

it("reads the settings file, and lets the environment override it", async () => {
  const root = await temp();
  await writeFile(
    hostEnvFile(root),
    "BUZZ_RELAY_URL=wss://relay.example.org\nANTHROPIC_API_KEY='from file'\n",
  );
  const env: NodeJS.ProcessEnv = { BUZZ_RELAY_URL: "wss://shell.example.org" };
  await loadHostEnv(root, env);
  expect(env).toEqual({
    BUZZ_RELAY_URL: "wss://shell.example.org",
    ANTHROPIC_API_KEY: "from file",
  });
  // No file is no settings.
  await loadHostEnv(await temp(), env);
});

it("installs a systemd user service that starts now and at login", async () => {
  const base = await target("linux", {
    script: "/opt/my buzz/100%/buzz-agent-host.mjs",
  });
  const made = { ...base, root: join(base.home, "$data") };
  const { ran, run } = manager();
  const { file } = await install(made, "wss://relay.example.org", run);
  expect(file).toBe(
    join(made.home, ".config/systemd/user/buzz-agent-host.service"),
  );
  const unit = await readFile(file, "utf8");
  // Paths are quoted, `%` is systemd's own specifier, and it expands `$`
  // only in a command.
  expect(unit).toContain(
    'ExecStart="/opt/node/bin/node" "/opt/my buzz/100%%/buzz-agent-host.mjs" run\n',
  );
  expect(unit).toContain(`Environment="BUZZ_AGENT_HOST_DATA=${made.root}"\n`);
  expect(unit).toContain('Environment="PATH=/opt/tools/bin:/usr/bin"\n');
  expect(unit).toContain("WantedBy=default.target");
  expect(ran).toEqual([
    "systemctl --user daemon-reload",
    "systemctl --user enable buzz-agent-host.service",
    "systemctl --user restart buzz-agent-host.service",
  ]);
  // The service starts without the installing shell, so the relay is saved,
  // in a file only its owner reads.
  const settings = hostEnvFile(made.root);
  expect(await readFile(settings, "utf8")).toBe(
    "BUZZ_RELAY_URL=wss://relay.example.org\n",
  );
  expect((await stat(settings)).mode & 0o777).toBe(0o600);

  // Installing again keeps the person's own settings, and refuses a relay the
  // service would not use.
  await writeFile(settings, "BUZZ_RELAY_URL=wss://kept.example.org\nA=1\n");
  await install(made, "wss://kept.example.org", run);
  await expect(install(made, "wss://relay.example.org", run)).rejects.toThrow(
    "wss://kept.example.org",
  );
  expect(await readFile(settings, "utf8")).toBe(
    "BUZZ_RELAY_URL=wss://kept.example.org\nA=1\n",
  );

  await uninstall(made, manager(["--user"]).run);
  await expect(stat(file)).rejects.toThrow();
  expect(await readFile(settings, "utf8")).toContain("kept.example.org");
});

it("installs a launchd agent that replaces a running one", async () => {
  const made = await target("darwin", { path: "/opt/a&b/bin:/usr/bin" });
  // Nothing is running the first time, so stopping it fails.
  const { ran, run } = manager(["bootout"]);
  const { file } = await install(made, "wss://relay.example.org", run);
  expect(file).toBe(
    join(made.home, "Library/LaunchAgents/xyz.block.buzz.agent-host.plist"),
  );
  const plist = await readFile(file, "utf8");
  expect(plist).toContain(
    "<string>/opt/node/bin/node</string>\n    <string>/opt/buzz/buzz-agent-host.mjs</string>\n    <string>run</string>",
  );
  expect(plist).toContain("<string>/opt/a&amp;b/bin:/usr/bin</string>");
  expect(plist).toContain(
    `<string>${join(made.root, "logs/host.log")}</string>`,
  );
  expect(ran).toEqual([
    "launchctl bootout gui/501/xyz.block.buzz.agent-host",
    `launchctl bootstrap gui/501 ${file}`,
  ]);
});

it("refuses a system with no service manager it knows", async () => {
  const made = await target("win32");
  await expect(
    install(made, "wss://relay.example.org", manager().run),
  ).rejects.toThrow("can't set up a service on win32");
});
