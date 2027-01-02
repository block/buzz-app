import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

it("grants only HTTP(S) opening to the app's own webviews, without file or application access", () => {
  const main = JSON.parse(read("../../src-tauri/capabilities/default.json"));
  const shared = JSON.parse(
    read("../../src-tauri/capabilities/shared-window.json"),
  );
  expect(main.webviews).toEqual(["main"]);
  expect(shared.webviews).toEqual(["main", "side"]);
  for (const capability of [main, shared]) {
    expect(capability.windows).toBeUndefined();
    expect(capability.remote).toBeUndefined();
  }
  const openerPermissions = [...main.permissions, ...shared.permissions].filter(
    (permission) =>
      (typeof permission === "string"
        ? permission
        : permission.identifier
      ).startsWith("opener:"),
  );
  expect(openerPermissions).toEqual([
    {
      identifier: "opener:allow-open-url",
      allow: [{ url: "https://*" }, { url: "http://*" }],
    },
  ]);
});
