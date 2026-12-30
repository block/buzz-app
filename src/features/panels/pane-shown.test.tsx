// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { PaneShownScope, useShownValue } from "./pane-shown";

it("holds a changing value while hidden and catches up when shown", () => {
  const Content = ({ value }: { value: string }) => useShownValue(value);
  const pane = (shown: boolean, value: string) => (
    <PaneShownScope shown={shown}>
      <Content value={value} />
    </PaneShownScope>
  );
  const { container, rerender } = render(pane(true, "one"));
  rerender(pane(true, "two"));
  rerender(pane(false, "two"));
  rerender(pane(false, "three"));
  expect(container.textContent).toBe("two");
  rerender(pane(true, "three"));
  expect(container.textContent).toBe("three");
});
