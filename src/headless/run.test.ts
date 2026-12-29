// @vitest-environment node
import { expect, it, vi } from "vitest";
import { refreshInBackground } from "./run";

it("test_a_rejected_background_refresh_is_logged_not_thrown", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = new Error("bad row");
  refreshInBackground({ refresh: () => Promise.reject(error) });
  await vi.waitFor(() =>
    expect(warn).toHaveBeenCalledWith(
      "The agents list was not refreshed",
      error,
    ),
  );
  warn.mockRestore();
});
