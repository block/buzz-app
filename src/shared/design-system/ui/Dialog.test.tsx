// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Dialog } from "./Dialog";

afterEach(cleanup);

// The portal attaches the popup a few commits after opening. A close inside
// that window must still unmount, or the closed backdrop keeps taking clicks.
test("a dialog closed in the commit after it opens still unmounts", async () => {
  let flash = () => {};
  function Example() {
    const [open, setOpen] = useState(false);
    const [closing, setClosing] = useState(false);
    flash = () => {
      setClosing(true);
      setOpen(true);
    };
    useEffect(() => {
      if (!open || !closing) return;
      setClosing(false);
      setOpen(false);
    }, [open, closing]);
    return <Dialog open={open} onOpenChange={setOpen} title="Settings" />;
  }
  render(<Example />);

  act(() => flash());

  await waitFor(() => {
    expect(document.querySelector(".buzz-dialog-backdrop")).toBeNull();
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
