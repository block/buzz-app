import { expect, it } from "vitest";
import { memoryStorage } from "./test-fakes";
import { autoResumes, syncHostAutoResumes } from "./auto-resume";

it("test_the_host_variable_turns_auto_resume_on_only_for_1", async () => {
  const storage = memoryStorage();
  await syncHostAutoResumes(storage, "1");
  expect(autoResumes(storage)).toBe(true);
  await syncHostAutoResumes(storage, "true");
  expect(autoResumes(storage)).toBe(false);
  await syncHostAutoResumes(storage, "1");
  await syncHostAutoResumes(storage, undefined);
  expect(autoResumes(storage)).toBe(false);
});
