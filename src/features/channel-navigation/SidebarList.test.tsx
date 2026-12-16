// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createRef } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { SidebarList } from "./SidebarList";

afterEach(cleanup);

test("the sidebar list fades only the edges with rows scrolled past them", () => {
  const ref = createRef<HTMLElement>();
  render(
    <SidebarList navigation={{ label: "Conversations", ref }}>
      <span>Row</span>
    </SidebarList>,
  );
  const list = screen.getByRole("navigation", { name: "Conversations" });
  expect(ref.current).toBe(list);
  expect(list).toHaveAttribute("data-scroll-fade", "scrolled");
  // At rest with nothing past either edge, the list stays crisp.
  expect(list).not.toHaveAttribute("data-overflow-start");
  expect(list).not.toHaveAttribute("data-overflow-end");
  Object.defineProperty(list, "scrollHeight", { value: 300 });
  Object.defineProperty(list, "clientHeight", { value: 100 });
  fireEvent.scroll(list);
  expect(list).not.toHaveAttribute("data-overflow-start");
  expect(list).toHaveAttribute("data-overflow-end");
  list.scrollTop = 200;
  fireEvent.scroll(list);
  expect(list).toHaveAttribute("data-overflow-start");
  expect(list).not.toHaveAttribute("data-overflow-end");
});

test("the sidebar list fades its end from when it opens and as its rows change", async () => {
  let height = 300;
  // The list measures itself as it mounts, before a test can reach its element.
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 100,
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  });
  const rows = (names: string[]) => (
    <SidebarList navigation={{ label: "Conversations" }}>
      {names.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </SidebarList>
  );
  const { rerender } = render(rows(["Row 0", "Row 1", "Row 2"]));
  const list = screen.getByRole("navigation", { name: "Conversations" });
  await waitFor(() => expect(list).toHaveAttribute("data-overflow-end"));
  height = 100;
  rerender(rows(["Row 0"]));
  await waitFor(() => expect(list).not.toHaveAttribute("data-overflow-end"));
});
