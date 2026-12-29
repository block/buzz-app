// @vitest-environment node
import {
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { codexLauncher } from "../bundled/codex/launcher";
import { fakeHost } from "../bundled/pi/pi-testing";
import {
  nodeFileWrites,
  nodeHost,
  serveMcp,
  spawn,
  signedIn,
  spawnEnv,
  startTool,
  toolEnv,
  piReady,
  toolStatus,
  Turns,
} from "./node-host";

async function mcp(options?: { sharedSession?: boolean }) {
  const seen: unknown[] = [];
  const server = await serveMcp(async (message) => {
    seen.push(message);
    return { result: {} };
  }, options);
  const auth = Object.fromEntries(
    server.headers.map(({ name, value }) => [name, value]),
  );
  const post = (method: string, headers: Record<string, string> = auth) =>
    fetch(server.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: 1, method }),
    });
  const named = (id: string) => ({ ...auth, "mcp-session-id": id });
  return { server, seen, post, named };
}

it("test_serve_mcp_answers_only_its_token", async () => {
  const { server, seen, post } = await mcp();
  expect((await post("initialize", {})).status).toBe(401);
  expect(seen).toEqual([]);
  expect((await post("initialize")).status).toBe(200);
  await server.close();
});

it("test_serve_mcp_refuses_tools_outside_the_claimed_session_before_dispatch", async () => {
  const { server, seen, post, named } = await mcp();
  expect((await post("ping")).status).toBe(200);
  expect((await post("tools/call")).status).toBe(404);
  const opened = (await post("initialize")).headers.get("mcp-session-id");
  expect(opened).toMatch(/^[0-9a-f]{32}$/);
  seen.length = 0;
  expect((await post("tools/call")).status).toBe(404);
  expect((await post("tools/call", named("guess"))).status).toBe(404);
  expect(seen).toEqual([]);
  const call = await post("tools/call", named(opened ?? ""));
  expect(call.status).toBe(200);
  expect(call.headers.get("mcp-session-id")).toBe(opened);
  await server.close();
});

it("test_serve_mcp_stops_when_a_second_client_initializes", async () => {
  const { server, seen, post } = await mcp();
  await post("initialize");
  seen.length = 0;
  expect((await post("initialize")).status).toBe(404);
  await server.closed;
  expect(seen).toEqual([]);
});

it("test_serve_mcp_lets_a_shared_session_join", async () => {
  const { server, post, named } = await mcp({ sharedSession: true });
  const first = (await post("initialize")).headers.get("mcp-session-id");
  const second = (await post("initialize")).headers.get("mcp-session-id");
  expect(second).toBe(first);
  expect((await post("tools/call", named("wrong"))).status).toBe(404);
  expect((await post("tools/call", named(first ?? ""))).status).toBe(200);
  await server.close();
});

it("test_serve_mcp_survives_a_client_hanging_up_mid_request", async () => {
  const { server, post } = await mcp();
  const url = new URL(server.url);
  await new Promise<void>((done) => {
    const partial = request({
      host: url.hostname,
      port: url.port,
      path: url.pathname,
      method: "POST",
      headers: {
        authorization: server.headers[0]?.value ?? "",
        "content-length": "1000",
      },
    });
    partial.on("error", () => done());
    partial.write("{", () => setTimeout(() => partial.destroy(), 20));
    partial.on("close", () => done());
  });
  expect((await post("initialize")).status).toBe(200);
  await server.close();
});

it("test_a_command_watch_gets_only_a_minimal_environment", () => {
  const from = {
    PATH: "/bin",
    HOME: "/home/node",
    GITHUB_TOKEN: "gh",
    ANTHROPIC_API_KEY: "key",
    BUZZ_PRIVATE_KEY: "nsec",
  };
  expect(
    spawnEnv(
      "attention-command",
      { env: { BUZZ_ATTENTION_COMMAND: "[]" } },
      from,
    ),
  ).toEqual({ PATH: "/bin", HOME: "/home/node", BUZZ_ATTENTION_COMMAND: "[]" });
});

it("test_a_command_with_a_connection_runs_under_the_helper", async () => {
  const root = await mkdtemp(join(tmpdir(), "node-host-"));
  const fake = join(root, "helper");
  await writeFile(
    fake,
    '#!/bin/sh\necho "$BUZZ_AGENT_CONNECTION"; echo "$@"\n',
    { mode: 0o755 },
  );
  process.env.BUZZ_AGENT_COMMAND_BIN = fake;
  try {
    let out = "";
    const tool = await spawn("attention-command", {
      args: ["echo", "hi"],
      mcp: { url: "http://127.0.0.1:1/mcp", headers: [] },
      onStdout: (data) => (out += data),
    });
    expect(await tool.exited).toBe(0);
    expect(out.split("\n")).toEqual([
      JSON.stringify({ url: "http://127.0.0.1:1/mcp", headers: [] }),
      `--launch bash -c exec "$@" attention echo hi`,
      "",
    ]);
  } finally {
    delete process.env.BUZZ_AGENT_COMMAND_BIN;
  }
});

it("test_pi_starts_on_bash_from_the_home_folder", async () => {
  let out = "";
  const tool = await spawn("pi-sh", {
    args: ['echo "$PWD" "$1"', "pi.sh", "x"],
    cwd: "~",
    onStdout: (data) => (out += data),
  });
  expect(await tool.exited).toBe(0);
  expect(out).toBe(`${await realpath(homedir())} x\n`);
});

it("test_a_protected_process_is_refused", async () => {
  await expect(spawn("pi-protected-sh")).rejects.toThrow(
    "No process pi-protected-sh here",
  );
  await expect(
    spawn("pi-sh", { protection: { readOnlyPaths: [], hiddenPaths: [] } }),
  ).rejects.toThrow("Protected agents don't run on this host");
});

it("test_pi_is_ready_only_for_a_model_pi_itself_can_run", async () => {
  // Pi's host as it answers: `configured` only where its own auth lookup
  // found a usable credential, so not a `$NAME` key or an unsigned OAuth
  // provider such as Databricks.
  const ready = (
    defaults: { provider?: string; model?: string },
    configured: readonly string[],
  ) => {
    const pi = fakeHost(
      {
        providers: () => ({
          providers: ["anthropic", "databricks"].map((id) => ({
            id,
            name: id,
            key: id === "anthropic",
            signsIn: id === "databricks",
            ...(configured.includes(id) ? { configured: "auth.json" } : {}),
          })),
          defaults,
        }),
        models: () => [
          { id: "claude-sonnet-4-5", name: "Sonnet", thinking: [] },
        ],
      },
      { close: true },
    );
    return piReady({}, pi.spawn);
  };
  const sonnet = { provider: "anthropic", model: "claude-sonnet-4-5" };
  expect(await ready(sonnet, ["anthropic"])).toBe(true);
  // An Anthropic key of `$NAME`, which Pi doesn't use.
  expect(await ready(sonnet, [])).toBe(false);
  expect(
    await ready({ provider: "databricks", model: "claude-sonnet-4-5" }, []),
  ).toBe(false);
  expect(
    await ready({ provider: "anthropic", model: "no-such-model" }, [
      "anthropic",
    ]),
  ).toBe(false);
  expect(await ready({ provider: "anthropic" }, ["anthropic"])).toBe(false);
});

it("test_a_pi_request_stays_open_until_its_answer", () => {
  const turns = new Turns();
  turns.sent(JSON.stringify({ id: 1, method: "wait", params: {} }));
  expect(turns.open).toBe(true);
  turns.sent(JSON.stringify({ id: 2, method: "deliver", params: {} }));
  turns.heard(JSON.stringify({ id: 1, result: {} }));
  expect(turns.open).toBe(true);
  turns.heard(JSON.stringify({ id: 2, result: {} }));
  expect(turns.open).toBe(false);
});

it("test_spawn_refuses_an_undeclared_process", async () => {
  await expect(spawn("read")).rejects.toThrow("No process read here");
});

it("test_codex_home_links_to_the_operators_codex_home", async () => {
  const root = await mkdtemp(join(tmpdir(), "node-host-"));
  const shared = join(root, "codex");
  await mkdir(shared);
  await writeFile(join(shared, "config.toml"), "");
  process.env.CODEX_HOME = shared;
  try {
    const launcher = codexLauncher(nodeHost(root), nodeFileWrites);
    const prepared = await launcher?.prepare();
    expect(prepared?.shared).toBe(await realpath(shared));
    expect(await readlink(join(prepared?.home ?? "", "config.toml"))).toBe(
      join(await realpath(shared), "config.toml"),
    );
  } finally {
    delete process.env.CODEX_HOME;
  }
});

it("test_each_tool_gets_the_operators_environment_without_buzz_variables", () => {
  const from = {
    PATH: "/bin",
    GITHUB_TOKEN: "gh",
    BUZZ_PRIVATE_KEY: "key",
    BUZZ_RELAY_URL: "wss://relay",
    BUZZ_AGENT_HOST_DATA: "/data",
    buzz_auth_tag: "tag",
    NOSTR_SECRET: "nsec",
  };
  expect(toolEnv("codex", from)).toEqual({ PATH: "/bin", GITHUB_TOKEN: "gh" });
  expect(toolEnv("claude", from)).toMatchObject({
    GITHUB_TOKEN: "gh",
    DISABLE_AUTOUPDATER: "1",
  });
});

const node = (script: string) => [process.execPath, "-e", script];
const LIMITS = { maxLine: 1000, idleMs: 300 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

it("test_a_line_over_the_cap_stops_the_tool_even_when_it_ends", async () => {
  const heard: string[] = [];
  const tool = await startTool(
    "cap",
    node(
      "process.stdout.write('x'.repeat(5000) + '\\n'); setInterval(() => {}, 1000)",
    ),
    process.env,
    { onStdout: (data) => heard.push(data) },
    LIMITS,
  );
  expect(await tool.exited).toBeNull();
  expect(heard.join("")).not.toContain("x".repeat(5000));
});

it("test_a_quiet_open_turn_stops_the_tool_but_an_idle_one_does_not", async () => {
  const echo = node(
    "process.stdin.on('data', () => process.stdout.write(JSON.stringify({ type: 'system' }) + '\\n'))",
  );
  const idle = await startTool("idle", echo, process.env, {}, LIMITS);
  await wait(600);
  expect(
    await Promise.race([idle.exited, wait(10).then(() => "running")]),
  ).toBe("running");
  await idle.kill();
  const stalled = await startTool("stalled", echo, process.env, {}, LIMITS);
  await stalled.write(`${JSON.stringify({ type: "user" })}\n`);
  expect(await stalled.exited).toBeNull();
});

it("test_kill_stops_the_tools_children_too", async () => {
  let out = "";
  const tool = await startTool(
    "group",
    ["sh", "-c", "sleep 30 & echo $!; wait"],
    process.env,
    { onStdout: (data) => (out += data) },
    LIMITS,
  );
  while (!out.includes("\n")) await wait(10);
  const child = Number(out.trim());
  await tool.kill();
  await wait(50);
  expect(() => process.kill(child, 0)).toThrow();
});

it("test_a_leaders_exit_stops_children_that_outlive_it", async () => {
  let out = "";
  const tool = await startTool(
    "orphans",
    ["sh", "-c", "sleep 30 & echo $!"],
    process.env,
    { onStdout: (data) => (out += data) },
    LIMITS,
  );
  expect(await tool.exited).toBe(0);
  const child = Number(out.trim());
  await wait(50);
  expect(() => process.kill(child, 0)).toThrow();
});

it("test_output_still_in_the_pipe_when_the_leader_exits_arrives", async () => {
  let out = "";
  const tool = await startTool(
    "final",
    ["sh", "-c", "head -c 300000 /dev/zero | tr '\\0' x; echo FINAL"],
    process.env,
    { onStdout: (data) => (out += data) },
    { ...LIMITS, maxLine: 1_000_000 },
  );
  expect(await tool.exited).toBe(0);
  expect(out.endsWith("FINAL\n")).toBe(true);
});

it("test_output_drained_after_exit_leaves_no_quiet_timer_armed", async () => {
  const armed = new Set<unknown>();
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const spies = [
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      ...args: Parameters<typeof set>
    ) => {
      const timer = set(...args);
      if (args[1] === LIMITS.idleMs) armed.add(timer);
      return timer;
    }) as typeof set),
    vi.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
      armed.delete(timer);
      clear(timer);
    }),
  ];
  try {
    const tool = await startTool(
      "drained",
      // Its own group outlives the leader's kill and writes once it exits.
      node(
        `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => process.stdout.write('late'), 100)"], { detached: true, stdio: ["ignore", "inherit", "ignore"] }); process.stdin.once("data", () => process.exit(0));`,
      ),
      process.env,
      {},
      LIMITS,
    );
    // A turn is open, so each chunk of output rearms the quiet timer.
    await tool.write('{"type":"user"}\n');
    expect(await tool.exited).toBe(0);
    expect(armed.size).toBe(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

it("test_crashes_of_a_working_tool_trip_the_breaker_but_probes_do_not", async () => {
  const fail = node("process.stdin.once('data', () => process.exit(1))");
  for (let probe = 0; probe < 6; probe++)
    await (
      await startTool("probe", node("process.exit(1)"), process.env, {}, LIMITS)
    ).exited;
  for (let crash = 0; crash < 5; crash++) {
    const tool = await startTool("crashy", fail, process.env, {}, LIMITS);
    await tool.write("go\n");
    await tool.exited;
  }
  await expect(
    startTool("crashy", fail, process.env, {}, LIMITS),
  ).rejects.toThrow("crashed 5 times");
  const probed = await startTool("probe", fail, process.env, {}, LIMITS);
  await probed.kill();
});

it("test_a_steered_claude_turn_or_a_refused_codex_start_closes", async () => {
  const turns = new Turns();
  turns.sent('{"type":"user"}');
  turns.sent('{"type":"user"}');
  turns.heard('{"type":"result"}');
  turns.sent('{"id":7,"method":"turn/start"}');
  turns.heard('{"id":7,"error":{"message":"busy"}}');
  expect(turns.open).toBe(false);
});

it("test_goose_keeps_the_operators_provider_unless_settings_name_one", () => {
  const from = {
    GOOSE_PROVIDER: "anthropic",
    GOOSE_MODEL: "claude",
    BUZZ_PRIVATE_KEY: "secret",
  };
  const unset = {
    GOOSE_PROVIDER: null,
    GOOSE_MODEL: null,
    BUZZ_PRIVATE_KEY: null,
  };
  expect(spawnEnv("goose", { env: unset }, from)).toMatchObject({
    GOOSE_PROVIDER: "anthropic",
    GOOSE_MODEL: "claude",
  });
  expect(
    spawnEnv("goose", { env: unset }, from).BUZZ_PRIVATE_KEY,
  ).toBeUndefined();
  expect(
    spawnEnv("goose", { env: { GOOSE_PROVIDER: "openai" } }, from),
  ).toMatchObject({ GOOSE_PROVIDER: "openai" });
  expect(
    spawnEnv(
      "codex",
      { env: { OPENAI_API_KEY: null } },
      { OPENAI_API_KEY: "k" },
    ).OPENAI_API_KEY,
  ).toBeUndefined();
});

it("test_goose_signs_in_with_its_config_or_a_provider_and_credential", async () => {
  const root = await mkdtemp(join(tmpdir(), "goose-"));
  const empty = { HOME: root, XDG_CONFIG_HOME: join(root, "xdg") };
  expect(signedIn("goose", { ...empty, GOOSE_PATH_ROOT: root })).toBe(false);
  await mkdir(join(root, "config"));
  await writeFile(
    join(root, "config", "config.yaml"),
    "GOOSE_PROVIDER: openai\n",
  );
  expect(signedIn("goose", { ...empty, GOOSE_PATH_ROOT: root })).toBe(true);
  await mkdir(join(root, "xdg", "goose"), { recursive: true });
  await writeFile(join(root, "xdg", "goose", "config.yaml"), "");
  expect(signedIn("goose", empty)).toBe(true);
  const none = { HOME: root, XDG_CONFIG_HOME: join(root, "none") };
  expect(signedIn("goose", { ...none, GOOSE_PROVIDER: "openai" })).toBe(false);
  expect(
    signedIn("goose", {
      ...none,
      GOOSE_PROVIDER: "openai",
      OPENAI_API_KEY: "k",
    }),
  ).toBe(true);
});

it("test_claude_signed_in_by_itself_is_ready", async () => {
  // A `claude` that answers `auth status --json` with `body`, and refuses
  // any other invocation but `--version`.
  const claude = async (body: string) => {
    const bin = await mkdtemp(join(tmpdir(), "claude-bin-"));
    await writeFile(
      join(bin, "claude"),
      [
        "#!/bin/sh",
        '[ "$#" = 1 ] && [ "$1" = --version ] && exit 0',
        '[ "$#" = 3 ] && [ "$1" = auth ] && [ "$2" = status ] && [ "$3" = --json ] || exit 2',
        body,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    return { PATH: `${bin}:/usr/bin:/bin`, HOME: bin };
  };
  const answer = (loggedIn: boolean) =>
    claude(`echo '{"loggedIn":${loggedIn}}'\nexit ${loggedIn ? 0 : 1}`);
  expect(await toolStatus("claude", await answer(true))).toBe("ready");
  expect(await toolStatus("claude", await answer(false))).toBe("signed out");
  expect(await toolStatus("claude", { PATH: "/nonexistent" })).toBe("missing");
  // A probe that times out is no sign-in: one that ignores SIGTERM is still
  // ended, and one that answered before it hung is not believed.
  const ignoresTerm = await claude("trap '' TERM\nexec sleep 30");
  expect(await toolStatus("claude", ignoresTerm, 200)).toBe("signed out");
  const answersThenHangs = await claude(
    `echo '{"loggedIn":true}'\nexec sleep 30`,
  );
  expect(await toolStatus("claude", answersThenHangs, 200)).toBe("signed out");
});

it("test_codex_is_ready_only_with_a_saved_login_and_an_api_key_is_unchecked", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-"));
  const from = { HOME: root, CODEX_HOME: root };
  expect(signedIn("codex", { ...from, OPENAI_API_KEY: "k" })).toBe(false);
  await writeFile(join(root, "auth.json"), "{}");
  expect(signedIn("codex", from)).toBe(true);
});
