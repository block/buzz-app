import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = await readFile(
  new URL("../../src-tauri/src/undo-request.js", import.meta.url),
  "utf8",
);

function request(target, browserSessionId = null) {
  return runInNewContext(`(() => { ${script}\nreturn _requestUndo(); })()`, {
    document: { activeElement: target },
    browserSessionId,
    Event,
  });
}

test("the focused outline can claim native Edit undo", () => {
  const target = new EventTarget();
  target.closest = () => null;
  assert.equal(request(target), "unhandled");
  target.addEventListener("buzz:undo", (event) => event.preventDefault());
  assert.equal(request(target), "handled");
});

test("native Edit undo keeps guest browsers and editable fields native", () => {
  const target = {
    closest: () => null,
    dispatchEvent() {
      assert.fail("The native editor should receive the action");
    },
  };
  assert.equal(request(target, "guest"), "unhandled");
  assert.equal(request({ ...target, isContentEditable: true }), "unhandled");
  assert.equal(request({ ...target, closest: () => ({}) }), "unhandled");
});
