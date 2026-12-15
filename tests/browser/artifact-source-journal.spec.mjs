import { test, expect } from "./source-fixture.mjs";

test("a new page can reopen the signed artifact revision saved before publishing", async ({
  page,
  context,
  sourceOrigin,
}) => {
  const target = `${sourceOrigin}/source-journal-test`;
  await context.route(target, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Source revision journal</title>",
    }),
  );
  await page.goto(target);
  const coordinate = {
    home: "home",
    artifact: "artifact",
    revision: "signed-id",
  };
  const wire = JSON.stringify({
    id: coordinate.revision,
    content: "saved ciphertext",
  });
  await page.evaluate(
    async ({ coordinate, wire }) => {
      const { artifactSourceJournal } = await import(
        "/src/features/relay/artifact-source-journal.ts"
      );
      await artifactSourceJournal("owner@relay").save(
        "provider/consumer/scope",
        {
          coordinate,
          wire,
          intent: "dispatch-intent",
          guard: { kind: "dispatch", operation: "claim" },
        },
      );
    },
    { coordinate, wire },
  );

  await page.reload();
  const reopened = await page.evaluate(async (coordinate) => {
    const { artifactSourceJournal, purgeArtifactSourceJournal } = await import(
      "/src/features/relay/artifact-source-journal.ts"
    );
    const scope = "provider/consumer/scope";
    const journal = artifactSourceJournal("owner@relay");
    const saved = await journal.read(scope, coordinate.revision);
    const wrongScope = await journal.read("other-scope", coordinate.revision);
    const otherOwner = artifactSourceJournal("other-owner@relay");
    const otherBefore = await otherOwner.read(scope, coordinate.revision);
    const duplicate = await journal.save(scope, {
      ...saved,
      coordinate: { ...coordinate, revision: "new-signature" },
      wire: "new ciphertext",
    });
    await journal.confirm(scope, coordinate.revision);
    const receipt = await journal.read(scope, coordinate.revision);
    await otherOwner.save(scope, saved);
    await purgeArtifactSourceJournal("owner@relay");
    return {
      saved: saved.wire,
      duplicate,
      refused: !wrongScope && !otherBefore,
      receipt: receipt.wire,
      removed: !(await journal.read(scope, coordinate.revision)),
      preserved: (await otherOwner.read(scope, coordinate.revision))?.wire,
    };
  }, coordinate);
  expect(reopened).toEqual({
    saved: wire,
    duplicate: coordinate,
    refused: true,
    receipt: null,
    removed: true,
    preserved: wire,
  });
});
