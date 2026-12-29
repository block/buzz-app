// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startDeviceIndex } from "../../features/search/device-index";
import type { RelayData } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import {
  keypair,
  message,
  metadata,
  roster,
  scriptedTransport,
  signed,
} from "../../features/relay/testing";
import type {
  DecisionRequest,
  DecisionResult,
  Decisions,
} from "../../features/decisions/service";
import { setMessageSortPreference } from "../../features/search/message-sort-preference";
import { SEARCH_DEBOUNCE_MS } from "../../shared/search-debounce";
import { RERANK_WAIT } from "./message-rerank";
import { SHIFT_GUARD_MS } from "../../features/search/use-search-highlight";
import { SearchResults } from "./SearchResults";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setMessageSortPreference("relevance");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

/** #crew with one message this device already received, searched with the
 * device index on. Relay searches wait on the scripted wire. */
async function deviceSearch(
  options: { searchSort?: boolean; channelName?: string } = {},
) {
  vi.useFakeTimers();
  const relay = keypair();
  const viewer = keypair();
  const wire = scriptedTransport(viewer.pubkey, relay.pubkey);
  const known = message(viewer, "crew", "deploy rollback notes", 1700000050);
  const discovery = [
    metadata(relay, "crew", options.channelName ?? "crew"),
    roster(relay, "crew", [viewer.pubkey]),
    known,
  ];
  const owner = createRelaySession({
    ...wire.transport,
    ...(options.searchSort && { searchSort: true }),
    query(filters, signal) {
      // Relay searches are scripted; every other read finds the channel.
      if (
        filters.some(
          (filter) => filter.search !== undefined && !filter.kinds?.includes(0),
        )
      )
        return wire.transport.query(filters, signal);
      return Promise.resolve(
        discovery.filter((event) =>
          filters.some(
            (filter) =>
              (!filter.kinds || filter.kinds.includes(event.kind)) &&
              (!filter.ids || filter.ids.includes(event.id)),
          ),
        ),
      );
    },
  });
  await owner.session.channels.ensureList();
  const index = startDeviceIndex({
    snapshot: () => ({
      status: "ready",
      generation: 1,
      scope: "community:viewer",
      session: owner.session,
    }),
    subscribe: () => () => {},
  } as unknown as RelayData);
  await vi.advanceTimersByTimeAsync(5000);
  // The app already received this message, as opening #crew would.
  await owner.session.read([{ ids: [known.id], limit: 1 }]);
  return {
    viewer,
    wire,
    known,
    /** What reads other than relay searches find. */
    stored: discovery,
    props: {
      session: owner.session,
      onQueryChange: () => {},
      input: createRef<HTMLElement>(),
      pages: [],
      openNewMessage: () => {},
      openConversation: () => {},
      deviceIndex: index,
    },
    dispose() {
      index.dispose();
      owner.dispose();
    },
  };
}
const rows = () =>
  screen
    .queryAllByRole("option")
    .map((row) => row.textContent ?? "")
    .filter((text) => text.includes("rollback"));

it("shows this device's matches while typing, then the relay's other hits below them", async () => {
  const { viewer, wire, known, stored, props, dispose } = await deviceSearch();
  try {
    const view = render(<SearchResults {...props} query="dplyrlbk" />);
    // Fuzzy letters find it on the key, before the relay is asked.
    expect(rows()).toEqual([expect.stringContaining("deploy rollback notes")]);
    expect(wire.pending).toHaveLength(0);
    view.rerender(<SearchResults {...props} query="rollback" />);
    expect(rows()).toEqual([expect.stringContaining("deploy rollback notes")]);
    await act(async () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
    // An edit this device never received: the row takes the relay's text.
    stored.push(
      signed(viewer, {
        kind: 40003,
        content: "rollback notes, edited",
        created_at: 1700000060,
        tags: [
          ["h", "crew"],
          ["e", known.id],
        ],
      }),
    );
    await act(async () =>
      wire
        .next()
        .respond([
          message(viewer, "crew", "rollback runbook", 1700000100),
          known,
        ]),
    );
    expect(rows()).toEqual([
      expect.stringContaining("rollback notes, edited"),
      expect.stringContaining("rollback runbook"),
    ]);
  } finally {
    dispose();
  }
});

it("keeps a matching channel first when the relay's hits join below device rows", async () => {
  const { viewer, wire, known, props, dispose } = await deviceSearch({
    channelName: "ops-rollback",
  });
  const sections = () =>
    screen
      .getAllByRole("group")
      .map((group) => group.getAttribute("aria-label"))
      .filter((label) => label === "Channels" || label === "Messages");
  try {
    render(<SearchResults {...props} query="rollback" />);
    expect(sections()).toEqual(["Channels", "Messages"]);
    await act(async () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
    // Enough hits that, arriving alone, they would lead.
    await act(async () =>
      wire
        .next()
        .respond([
          ...Array.from({ length: 8 }, (_, n) =>
            message(viewer, "crew", `rollback step ${n}`, 1700000100 + n),
          ),
          known,
        ]),
    );
    expect(rows()).toContainEqual(expect.stringContaining("rollback step"));
    expect(sections()).toEqual(["Channels", "Messages"]);
  } finally {
    dispose();
  }
});

it("leaves Most recent to the relay's order", async () => {
  setMessageSortPreference("newest");
  const { viewer, wire, known, props, dispose } = await deviceSearch({
    searchSort: true,
  });
  try {
    render(
      <SearchResults
        {...props}
        query="rollback"
        scopedChannelId="crew"
        onScopeChange={() => {}}
      />,
    );
    expect(rows()).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
    await act(async () =>
      wire
        .next()
        .respond([
          message(viewer, "crew", "rollback runbook", 1700000100),
          known,
        ]),
    );
    expect(rows()).toEqual([
      expect.stringContaining("rollback runbook"),
      expect.stringContaining("deploy rollback notes"),
    ]);
  } finally {
    dispose();
  }
});

const settle = () =>
  act(async () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
const press = (key: string) =>
  fireEvent.keyDown(screen.getByRole("combobox"), { key });
const openGroup = (name: RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const groups = () =>
  screen
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-label"))
    .filter((label) => label === "Channels" || label === "Messages");

/** ⌘K with a channel above one message, by relevance. */
async function searchRollback(options: { deviceIndex?: undefined } = {}) {
  const search = await deviceSearch({
    searchSort: true,
    channelName: "rollback",
  });
  const openConversation = vi.fn();
  const onQueryChange = vi.fn();
  const results = (query: string) => (
    <SearchResults
      {...search.props}
      {...options}
      query={query}
      onQueryChange={onQueryChange}
      openConversation={openConversation}
    />
  );
  const view = render(results("rollback"));
  await settle();
  await act(async () => search.wire.next().respond([search.known]));
  expect(groups()).toEqual(["Channels", "Messages"]);
  return {
    ...search,
    openConversation,
    onQueryChange,
    edit: (query: string) => view.rerender(results(query)),
  };
}

/** `searchRollback`, then `before`, then Most recent, which the relay has not
 * answered yet. */
async function chooseMostRecent(before: () => void = () => {}) {
  const search = await searchRollback();
  before();
  openGroup(/^Sort messages/);
  await settle();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Most recent" }));
  return {
    ...search,
    newest: message(search.viewer, "crew", "rollback runbook", 1700000100),
    async answer(
      hits: Parameters<ReturnType<typeof search.wire.next>["respond"]>[0],
    ) {
      await settle();
      const request = search.wire.next();
      expect(request.filters[0]).toMatchObject({ search_sort: "newest" });
      await act(async () => request.respond(hits));
    },
  };
}

it.each([
  {
    from: "a row under the pointer",
    before: () => {
      // The channel, whose row stays as the order changes.
      const [row] = screen.getAllByRole("option");
      if (!row) return;
      fireEvent.pointerMove(row, { clientX: 1, clientY: 1 });
      fireEvent.pointerMove(row, { clientX: 2, clientY: 2 });
      expect(row).toHaveAttribute("aria-selected", "true");
    },
  },
  {
    from: "a highlight scrolled out of view",
    before: () => {
      const results = document.querySelector(".search-palette-scroll");
      if (results) fireEvent.scroll(results);
    },
  },
  { from: "Channels shown whole", before: () => openGroup(/^Channels/) },
  {
    from: "Messages shown whole",
    before: () => openGroup(/^Messages/),
    shown: ["Messages"],
  },
])(
  "leads with the newest messages, and Enter opens one only once shown, from $from",
  async ({ before, shown = ["Messages", "Channels"] }) => {
    const { answer, known, newest, openConversation, dispose } =
      await chooseMostRecent(before);
    try {
      expect(groups()).toEqual(shown);
      press("Enter");
      expect(openConversation).not.toHaveBeenCalled();
      await answer([newest, known]);
      expect(groups()).toEqual(shown);
      // One that just landed doesn't take an Enter meant for what it replaced.
      press("Enter");
      expect(openConversation).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(SHIFT_GUARD_MS));
      press("Enter");
      expect(openConversation).toHaveBeenCalledExactlyOnceWith(
        "crew",
        newest.id,
      );
    } finally {
      dispose();
    }
  },
);

it("keeps the newest messages first when the highlight moves before they arrive", async () => {
  const { answer, known, newest, dispose } = await chooseMostRecent();
  try {
    press("ArrowDown");
    await answer([newest, known]);
    expect(groups()).toEqual(["Messages", "Channels"]);
  } finally {
    dispose();
  }
});

it("highlights the newest message once it arrives after the pointer came and went", async () => {
  const { answer, known, newest, dispose } = await chooseMostRecent();
  try {
    const row = screen.getAllByRole("option")[0] as HTMLElement;
    fireEvent.pointerMove(row, { clientX: 1, clientY: 1 });
    fireEvent.pointerMove(row, { clientX: 2, clientY: 2 });
    expect(row).toHaveAttribute("aria-selected", "true");
    fireEvent.pointerLeave(screen.getByRole("listbox"));
    expect(row).toHaveAttribute("aria-selected", "false");
    await answer([newest, known]);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent(
      "rollback runbook",
    );
  } finally {
    dispose();
  }
});

it("ignores Enter while the newest messages load, even when none are found", async () => {
  const { answer, openConversation, dispose } = await chooseMostRecent();
  try {
    // Nor does anything look ready to open.
    expect(
      screen.getByRole("button", { name: /^Channels/ }),
    ).not.toHaveTextContent("Best match");
    expect(
      screen.getByRole("complementary", { name: "Preview" }),
    ).not.toHaveTextContent("rollback");
    press("Enter");
    await answer([]);
    expect(groups()).toEqual(["Channels"]);
    expect(
      screen.getByRole("button", { name: /^Channels.*Best match/ }),
    ).toBeVisible();
    expect(openConversation).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("keeps a failed search's Enter and moved highlight off other results, and leads again on retry", async () => {
  const { answer, wire, known, newest, openConversation, dispose } =
    await chooseMostRecent();
  const highlighted = () => screen.getByRole("option", { selected: true });
  try {
    press("Enter");
    await settle();
    await act(async () => wire.next().fail(new Error("relay down")));
    expect(openConversation).not.toHaveBeenCalled();
    press("ArrowDown");
    const row = highlighted().textContent;
    fireEvent.click(screen.getByRole("button", { name: /^Retry/ }));
    await answer([newest, known]);
    expect(groups()).toEqual(["Messages", "Channels"]);
    expect(highlighted()).toHaveTextContent(row ?? "");
  } finally {
    dispose();
  }
});

it.each(["rollback after:", "rollback bef"])(
  "adds the filter suggested for %s at once while the newest messages load",
  async (query) => {
    const { edit, onQueryChange, dispose } = await chooseMostRecent();
    try {
      edit(query);
      press("Enter");
      expect(onQueryChange).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  },
);

it("opens a channel from Channels shown whole while the newest messages load", async () => {
  const { edit, openConversation, dispose } = await chooseMostRecent();
  try {
    openGroup(/^Channels/);
    edit("rollbac");
    press("Enter");
    expect(openConversation).toHaveBeenCalledOnce();
  } finally {
    dispose();
  }
});

it("keeps an early Enter in Messages off a channel when the search fails", async () => {
  const { edit, wire, openConversation, dispose } = await searchRollback({
    deviceIndex: undefined,
  });
  try {
    openGroup(/^Messages/);
    edit("rollbac");
    press("Enter");
    await settle();
    await act(async () => wire.next().fail(new Error("relay down")));
    expect(groups()).toContain("Channels");
    expect(openConversation).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

/** A rerank favouring the runbook. Each call waits until the test answers. */
function favourRunbook() {
  const answers: (() => void)[] = [];
  const decisions = {
    status: () => "ready",
    subscribe: () => () => {},
    decide: (request: DecisionRequest) =>
      new Promise<DecisionResult>((resolve) => {
        const { candidates } = JSON.parse(request.state) as {
          candidates: { n: number; text: string }[];
        };
        answers.push(() =>
          resolve({
            outcome: "answered",
            backend: "test",
            model: "test",
            answers: Object.fromEntries(
              candidates.map(({ n, text }) => [
                `m${n}`,
                {
                  type: "yes_no",
                  probability: text.endsWith("runbook") ? 0.9 : 0.1,
                },
              ]),
            ),
          }),
        );
      }),
  } as unknown as Decisions;
  return { decisions, answers };
}

it("adds the relay's hits once, reranked, or as they came when the rerank runs late", async () => {
  const { decisions, answers } = favourRunbook();
  const { viewer, wire, known, props, dispose } = await deviceSearch();
  const relayHits = (query: string, tag = query, at = 1700000200) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
      await wire
        .next()
        .respond([
          message(viewer, "crew", `${tag} note`, at),
          message(viewer, "crew", `${tag} runbook`, at - 100),
          known,
        ]);
    });
  const device = [expect.stringContaining("deploy rollback notes")];
  try {
    // A rerank past the wait lets relay hits in as they came, and is dropped.
    const view = render(
      <SearchResults {...props} decisions={decisions} query="rollbacks" />,
    );
    await relayHits("rollbacks");
    expect(rows()).toEqual(device);
    await act(async () => vi.advanceTimersByTimeAsync(RERANK_WAIT));
    const asCame = [
      ...device,
      expect.stringContaining("rollbacks note"),
      expect.stringContaining("rollbacks runbook"),
    ];
    expect(rows()).toEqual(asCame);
    await act(async () => answers.shift()?.());
    expect(rows()).toEqual(asCame);

    // The relay's hits wait for the rerank, then join in its order.
    view.rerender(
      <SearchResults {...props} decisions={decisions} query="deploy" />,
    );
    await relayHits("deploy", "deploy rollback");
    expect(rows()).toEqual(device);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => answers.shift()?.());
    expect(rows()).toEqual([
      expect.stringContaining("deploy rollback runbook"),
      ...device,
      expect.stringContaining("deploy rollback note"),
    ]);

    // The first letters of a next word ask nothing new: the rows, their order
    // and their highlights stay, and no rerank starts.
    const reranked = rows();
    const marks = () =>
      [...document.querySelectorAll("mark")].map((mark) => mark.textContent);
    const marked = marks();
    for (const query of ["deploy ", "deploy r", "deploy ro"]) {
      view.rerender(
        <SearchResults {...props} decisions={decisions} query={query} />,
      );
      expect(rows()).toEqual(reranked);
      await act(async () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(rows()).toEqual(reranked);
      expect(marks()).toEqual(marked);
      expect(answers).toEqual([]);
    }

    // Returning to the timed-out query after another query reranked must not
    // leave the first query held: new relay hits wait for and apply a rerank.
    view.rerender(
      <SearchResults {...props} decisions={decisions} query="rollbacks" />,
    );
    await relayHits("rollbacks", "rollbacks revisit", 1700000250);
    expect(rows()).not.toContainEqual(
      expect.stringContaining("rollbacks revisit"),
    );
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(answers).toHaveLength(1);
    await act(async () => answers.shift()?.());
    expect(rows().slice(0, 2)).toEqual([
      expect.stringContaining("rollbacks runbook"),
      expect.stringContaining("rollbacks revisit runbook"),
    ]);
    expect(rows().at(-1)).toEqual(
      expect.stringContaining("rollbacks revisit note"),
    );
  } finally {
    dispose();
  }
});

it("reranks again on going back to Most relevant", async () => {
  const { decisions, answers } = favourRunbook();
  const { viewer, wire, known, props, dispose } = await deviceSearch({
    searchSort: true,
  });
  const note = message(viewer, "crew", "rollback note", 1700000200);
  const runbook = message(viewer, "crew", "rollback runbook", 1700000100);
  const sortBy = async (name: string) => {
    openGroup(/^Sort messages/);
    await settle();
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  const answer = async () => {
    await settle();
    await act(async () => wire.next().respond([note, runbook, known]));
  };
  try {
    render(<SearchResults {...props} decisions={decisions} query="rollback" />);
    await answer();
    await act(async () => vi.advanceTimersByTimeAsync(RERANK_WAIT));
    expect(rows()).toHaveLength(3);
    answers.length = 0;

    await sortBy("Most recent");
    await answer();
    await sortBy("Most relevant");
    // The hits this device received since then show before the relay answers.
    expect(rows()).toHaveLength(3);
    await answer();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(rows()[0]).not.toContain("rollback runbook");
    await act(async () => answers.at(-1)?.());
    expect(rows()[0]).toContain("rollback runbook");
  } finally {
    dispose();
  }
});
