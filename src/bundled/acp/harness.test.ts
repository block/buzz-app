// Starting and checking an ACP agent's harness from its confirmed launch.
import { afterEach, describe, expect, it, vi } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../../features/agent-harness/acp/process";
import { flush } from "../goose/goose-testing";
import { fakeHarness } from "./acp-testing";
import { approve, type Config, DEFAULT_CONFIG, UNCONFIRMED } from "./config";
import { readTranscript } from "../../features/agent-harness/acp/transcript";
import { check, HarnessProcess, READY, signIn, start } from "./harness";

const confirmed = (value: Partial<Config> = {}) =>
  approve({
    ...DEFAULT_CONFIG,
    preset: "cursor",
    command: "cursor-agent",
    args: ["acp"],
    workspace: "~/work",
    ...value,
  });

afterEach(() => {
  vi.useRealTimers();
});

describe("check", () => {
  it("starts the confirmed command with its args, protected env last, then stops it", async () => {
    const fake = fakeHarness();
    const value = await confirmed({
      args: ["acp", "--model", "x y"],
      env: { FOO: "1" },
    });
    expect(await check(fake.spawn, value)).toBe(READY);
    const [harness] = fake.harnesses;
    expect(harness?.options.cwd).toBe("~/work");
    expect(harness?.options.args).toEqual([
      "cursor-agent",
      "acp",
      "--model",
      "x y",
    ]);
    expect(harness?.options.env).toEqual({
      FOO: "1",
      BUZZ_PRIVATE_KEY: null,
      BUZZ_AUTH_TAG: null,
      BUZZ_RELAY_URL: null,
    });
    // The protected blanks come after the owner's env, so they win.
    expect(Object.keys(harness?.options.env ?? {})).toEqual([
      "FOO",
      "BUZZ_PRIVATE_KEY",
      "BUZZ_AUTH_TAG",
      "BUZZ_RELAY_URL",
    ]);
    expect(harness?.killed).toBe(true);
    // Check opens no session.
    expect(harness?.sent("session/new")).toEqual([]);
  });

  it("names the preset's install hint when the program is missing or can't run", async () => {
    for (const exitCode of [127, 126]) {
      const fake = fakeHarness({ exitCode });
      expect(await check(fake.spawn, await confirmed())).toBe(
        "cursor-agent wasn't found or couldn't run. Install the Cursor CLI: https://cursor.com/cli",
      );
    }
    const fake = fakeHarness({ exitCode: 127 });
    const custom = await confirmed({ preset: "custom", command: "my-acp" });
    expect(await check(fake.spawn, custom)).toBe(
      "my-acp wasn't found or couldn't run. Check it's installed and on your PATH.",
    );
  });

  it.each([
    "Could not start cursor-agent: No such file or directory (os error 2)",
    "Could not start C:\\missing\\cursor-agent: The system cannot find the path specified. (os error 3)",
  ])(
    "names the install hint when the host can't find the program: %s",
    async (message) => {
      const spawn = () => Promise.reject(new Error(message));
      expect(await check(spawn as never, await confirmed())).toBe(
        "cursor-agent wasn't found or couldn't run. Install the Cursor CLI: https://cursor.com/cli",
      );
    },
  );

  const refused = (fake: ReturnType<typeof fakeHarness>) =>
    fake.harnesses.flatMap((h) => h.received).find((m) => m.id === "asked")
      ?.result;

  it("refuses the permission a harness asks for while it is checked", async () => {
    for (const asks of ["initialize", "session/new"]) {
      const fake = fakeHarness({ asks });
      const probe = {
        resolveDirectory: async (path: string) => path,
        onState: () => undefined,
      };
      expect(await check(fake.spawn, await confirmed(), probe)).toBe(READY);
      expect(refused(fake)).toEqual({ outcome: { outcome: "cancelled" } });
    }
  });

  it("refuses the permission a harness asks for while its history is read", async () => {
    const fake = fakeHarness({
      asks: "session/load",
      capabilities: { mcpCapabilities: { http: true }, loadSession: true },
    });
    const stored = await confirmed();
    await readTranscript({
      start: (o) => start(fake.spawn, stored, o),
      cwd: "/work",
      sessionId: "old",
      threadOf: () => undefined,
    });
    expect(refused(fake)).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("refuses a harness without HTTP MCP", async () => {
    const fake = fakeHarness({
      capabilities: { mcpCapabilities: { http: false } },
    });
    expect(await check(fake.spawn, await confirmed())).toBe(
      "This Cursor cannot reach Buzz tools (no HTTP MCP support)",
    );
    expect(fake.harnesses[0]?.killed).toBe(true);
  });

  it("stops a harness that never answers initialize", async () => {
    const value = await confirmed();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fake = fakeHarness({ silent: ["initialize"] });
    const checking = check(fake.spawn, value);
    // The approval digest resolves outside the fake clock.
    while (!fake.harnesses[0]?.sent("initialize").length)
      await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await checking).toBe("Cursor did not answer initialize in 60s");
    expect(fake.harnesses[0]?.killed).toBe(true);
  });

  it("runs nothing once the launch changed after it was confirmed", async () => {
    const value = await confirmed();
    for (const changed of [
      { ...value, command: "other" },
      { ...value, args: ["acp", "--yolo"] },
      { ...value, env: { FOO: "1" } },
      { ...value, workspace: "~/elsewhere" },
    ]) {
      const fake = fakeHarness();
      expect(await check(fake.spawn, changed)).toBe(UNCONFIRMED);
      expect(fake.harnesses).toEqual([]);
    }
  });
});

describe("HarnessProcess", () => {
  it("kills a harness that is still starting when stopped", async () => {
    const fake = fakeHarness({ silent: ["initialize"], holdExit: true });
    const g = { id: 1, launch: await confirmed() };
    const harness = new HarnessProcess(fake.spawn, fake.serve, () => g);
    const starting = harness.get();
    await vi.waitFor(() => expect(fake.harnesses).toHaveLength(1));
    // A session needs it for a turn, so it may make room until stopped.
    const room = fake.harnesses[0]?.options.makeRoom;
    expect(room?.signal.aborted).toBe(false);
    harness.stop();
    await expect(starting).rejects.toThrow("The harness was stopped");
    expect(fake.harnesses[0]?.killed).toBe(true);
    expect(room?.signal.aborted).toBe(true);
  });

  it("starts a generation's own launch again after its harness exits", async () => {
    const fake = fakeHarness();
    const g = { id: 1, launch: await confirmed() };
    const harness = new HarnessProcess(fake.spawn, fake.serve, () => g);
    const first = await harness.get();
    await first.kill();
    await flush();
    await harness.get();
    expect(fake.harnesses).toHaveLength(2);
  });

  it("keeps an old generation's process while held, and stops it on release", async () => {
    const fake = fakeHarness();
    const launch = await confirmed();
    let current = { id: 1, launch };
    const harness = new HarnessProcess(fake.spawn, fake.serve, () => current);
    const old = current;
    await harness.at(old);
    const lease = harness.hold(old);
    current = { id: 2, launch };
    harness.reap();
    await flush();
    expect(fake.harnesses[0]?.killed).toBeFalsy();
    lease.release();
    lease.release();
    await flush();
    expect(fake.harnesses[0]?.killed).toBe(true);
  });

  it("stops only once a reaped and a cancelled-while-starting process have exited", async () => {
    const reaped = fakeHarness({ holdExit: true });
    const cancelled = fakeHarness({ silent: ["initialize"], holdExit: true });
    let spawned = 0;
    const spawn: typeof reaped.spawn = (id, o) =>
      (spawned++ === 0 ? reaped : cancelled).spawn(id, o);
    const launch = await confirmed();
    let current = { id: 1, launch };
    const harness = new HarnessProcess(spawn, reaped.serve, () => current);
    await harness.get();
    current = { id: 2, launch };
    harness.reap();
    const starting = harness.get().catch(() => undefined);
    await vi.waitFor(() => expect(cancelled.harnesses).toHaveLength(1));
    let stopped = false;
    const stopping = harness.stop().then(() => (stopped = true));
    await starting;
    await flush();
    expect(reaped.harnesses[0]?.killed).toBe(true);
    expect(cancelled.harnesses[0]?.killed).toBe(true);
    expect(stopped).toBe(false);
    reaped.harnesses[0]?.exit();
    await flush();
    expect(stopped).toBe(false);
    cancelled.harnesses[0]?.exit();
    await stopping;
  });
});

describe("sign-in", () => {
  const methods = [
    { id: "oauth", name: "Continue with Google" },
    { id: "key", name: "API key", type: "env_var" },
  ];
  const probe = {
    resolveDirectory: async (path: string) => path,
    onState: () => undefined,
  };

  it("says a harness needs sign-in, offering only the methods it runs itself", async () => {
    const fake = fakeHarness({
      authMethods: methods,
      errors: {
        "session/new": { code: -32000, message: "Authentication required" },
      },
    });
    expect(await check(fake.spawn, await confirmed(), probe)).toEqual({
      signIn: [methods[0]],
      reason: "Authentication required",
    });
  });

  it("waits for a harness cancelled while it starts to exit", async () => {
    const fake = fakeHarness({ holdExit: true });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    const spawn: typeof fake.spawn = (id, options) => {
      asked = true;
      return held.then(() => fake.spawn(id, options));
    };
    const controller = new AbortController();
    let settled = false;
    const signing = signIn(spawn, await confirmed(), "oauth", controller.signal)
      .catch(() => undefined)
      .finally(() => (settled = true));
    await vi.waitFor(() => expect(asked).toBe(true));
    controller.abort(new Error("Sign-in was cancelled"));
    await flush(20);
    expect(settled).toBe(false);
    release();
    await vi.waitFor(() => expect(fake.harnesses[0]?.killed).toBe(true));
    await flush(20);
    expect(settled).toBe(false);
    fake.harnesses[0]?.exit();
    await signing;
    expect(settled).toBe(true);
  });

  it("stays ready when listing models fails for another reason", async () => {
    const fake = fakeHarness({
      authMethods: methods,
      errors: { "session/new": { code: -32603, message: "Internal" } },
    });
    expect(await check(fake.spawn, await confirmed(), probe)).toBe(READY);
  });

  it("signs in with the chosen method, then stops its process", async () => {
    const fake = fakeHarness();
    await signIn(
      fake.spawn,
      await confirmed(),
      "oauth",
      new AbortController().signal,
    );
    const [harness] = fake.harnesses;
    expect(harness?.sent("authenticate")[0]?.params).toEqual({
      methodId: "oauth",
    });
    expect(harness?.killed).toBe(true);
  });

  it("cancels the outstanding authenticate request, then stops its process", async () => {
    const fake = fakeHarness({ silent: ["authenticate"] });
    const controller = new AbortController();
    const signing = signIn(
      fake.spawn,
      await confirmed(),
      "oauth",
      controller.signal,
    );
    const harness = await vi.waitFor(() => {
      const started = fake.harnesses[0];
      expect(started?.sent("authenticate")).toHaveLength(1);
      return started;
    });
    const request = harness?.sent("authenticate")[0];
    const reason = new Error("Sign-in was cancelled");
    controller.abort(reason);
    await expect(signing).rejects.toBe(reason);
    expect(harness?.sent("$/cancel_request")[0]?.params).toEqual({
      requestId: request?.id,
    });
    expect(harness?.killed).toBe(true);
  });

  it("writes Cancel before it stops a harness whose input is slow", async () => {
    const fake = fakeHarness({ silent: ["authenticate"] });
    let cancelledBeforeKill: boolean | undefined;
    const spawn: typeof fake.spawn = async (id, options) => {
      const process = await fake.spawn(id, options);
      return {
        ...process,
        write: async (data) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          await process.write(data);
        },
        kill: async () => {
          cancelledBeforeKill ??=
            fake.harnesses[0]?.sent("$/cancel_request").length === 1;
          await process.kill();
        },
      };
    };
    const controller = new AbortController();
    const signing = signIn(
      spawn,
      await confirmed(),
      "oauth",
      controller.signal,
    );
    await vi.waitFor(() =>
      expect(fake.harnesses[0]?.sent("authenticate")).toHaveLength(1),
    );
    controller.abort(new Error("Sign-in was cancelled"));
    await expect(signing).rejects.toThrow("Sign-in was cancelled");
    expect(cancelledBeforeKill).toBe(true);
  });

  it("reports a sign-in the harness refuses", async () => {
    const fake = fakeHarness({
      errors: {
        authenticate: {
          code: -32603,
          message: "Sign-in timed out. Try again.",
        },
      },
    });
    await expect(
      signIn(
        fake.spawn,
        await confirmed(),
        "oauth",
        new AbortController().signal,
      ),
    ).rejects.toThrow("Sign-in timed out. Try again.");
    expect(fake.harnesses[0]?.killed).toBe(true);
  });
});
