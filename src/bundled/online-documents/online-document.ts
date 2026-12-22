export type OnlineDocument = Readonly<{
  service: "google" | "microsoft" | "github";
  kind: "document" | "spreadsheet" | "presentation" | "file";
  key: string;
  url: string;
  viewUrl?: string;
}>;

type Kind = OnlineDocument["kind"];

const googleKinds: Readonly<Record<string, Kind>> = {
  document: "document",
  spreadsheets: "spreadsheet",
  presentation: "presentation",
};

const sharingKinds: Readonly<Record<string, Kind>> = {
  w: "document",
  x: "spreadsheet",
  p: "presentation",
  b: "file",
};

const MAX_URL_BYTES = 2048;
const MAX_GITHUB_LINE = 0x7fffffff;
const GITHUB_LINE_ANCHOR = /^#L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/;
const encoder = new TextEncoder();
const fits = (href: string) => encoder.encode(href).length <= MAX_URL_BYTES;

const GITHUB_HOSTS = new Set([
  "github.com",
  "www.github.com",
  "raw.githubusercontent.com",
]);
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const safeSegment = (part: string) =>
  !!part && part !== "." && part !== ".." && !/[/\\\p{Cc}]/u.test(part);

function isGitHubLineAnchor(hash: string) {
  const match = GITHUB_LINE_ANCHOR.exec(hash);
  if (!match?.[1]) return false;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  return (
    start >= 1 && end >= 1 && start <= MAX_GITHUB_LINE && end <= MAX_GITHUB_LINE
  );
}

function searchParam(params: URLSearchParams, name: string) {
  for (const [key, value] of params) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
}

function githubPage(input: string, url: URL, path: string) {
  const written = path.slice(1).split("/");
  const parts = written.map(decodeURIComponent);
  if (!parts.every(safeSegment)) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  const raw = url.hostname === "raw.githubusercontent.com";
  if (raw && owner.toLowerCase() === "wiki") return null;
  const route = raw ? "raw" : parts[2];
  if (route !== "blob" && route !== "raw") return null;
  if (isGitHubLineAnchor(url.hash)) return null;
  const file = parts.slice(raw ? 2 : 3);
  const named =
    file[0] === "refs" && (file[1] === "heads" || file[1] === "tags")
      ? file.slice(2)
      : file;
  const leaf = named.at(-1);
  if (
    !OWNER.test(owner) ||
    !REPO.test(repo) ||
    repo === "." ||
    repo === ".." ||
    named.length < 2 ||
    !leaf ||
    !/\.(?:md|markdown|mdown|mkd)$/i.test(leaf)
  ) {
    return null;
  }
  if (route === "blob") {
    if (
      ![...url.searchParams.keys()].some((name) => name.toLowerCase() === "raw")
    ) {
      return input;
    }
    const rendered = new URL(url);
    for (const name of [...rendered.searchParams.keys()]) {
      if (name.toLowerCase() === "raw") rendered.searchParams.delete(name);
    }
    return rendered.href;
  }
  return `https://github.com/${written.slice(0, 2).join("/")}/blob/${written.slice(raw ? 2 : 3).join("/")}${url.hash}`;
}

function fileKind(name: string) {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (
    ["doc", "docx", "docm", "dot", "dotx", "dotm", "odt", "rtf"].includes(
      extension,
    )
  ) {
    return "document";
  }
  if (
    ["xls", "xlsx", "xlsm", "xlsb", "xlt", "xltx", "xltm", "ods"].includes(
      extension,
    )
  ) {
    return "spreadsheet";
  }
  if (
    [
      "ppt",
      "pptx",
      "pptm",
      "pot",
      "potx",
      "potm",
      "pps",
      "ppsx",
      "ppsm",
      "odp",
    ].includes(extension)
  ) {
    return "presentation";
  }
  return "file";
}

export function onlineDocument(input: string) {
  const authority = /^https:\/\/([^/?#]+)(?=\/|[?#]|$)/i.exec(input);
  if (
    !authority?.[1] ||
    /[:@\s]/.test(authority[1]) ||
    /[\\ \p{Cc}]/u.test(input)
  ) {
    return null;
  }
  try {
    const url = new URL(input);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hostname !== authority[1].toLowerCase()
    ) {
      return null;
    }
    const path = input.slice(authority[0].length).split(/[?#]/, 1)[0] || "/";
    if (path !== url.pathname) return null;
    let service: OnlineDocument["service"] = "google";
    let kind: Kind | undefined;
    let docKey: string | undefined;
    let viewUrl: string | undefined;
    let link = input;
    if (GITHUB_HOSTS.has(url.hostname)) {
      service = "github";
      const page = githubPage(input, url, path);
      if (page) {
        kind = "document";
        link = page;
      }
    } else if (url.hostname === "docs.google.com") {
      const match =
        /^\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/(?:e\/[A-Za-z0-9_-]+\/pub(?:html)?(?:\/|$)|((?!e(?:\/|$))[A-Za-z0-9_-]+)(?:\/|$))/.exec(
          path,
        );
      const rest = match ? path.slice(match[0].length) : "";
      const isPublished =
        match !== null &&
        (match[2] === undefined || /^pub(?:html)?(?:\/|$)/i.test(rest));
      const nonHtmlOutput = [...url.searchParams].some(
        ([name, value]) =>
          name.toLowerCase() === "output" && value.toLowerCase() !== "html",
      );
      if (
        match?.[1] &&
        !/^(?:export|copy|gviz)(?:\/|$)/i.test(rest) &&
        !(isPublished && nonHtmlOutput)
      ) {
        kind = googleKinds[match[1]];
        if (match[2]) {
          docKey = `google:${kind}:${match[2]}`;
          if (!isPublished) {
            const view = new URL(url);
            view.pathname = match[0].replace(/\/?$/, "/preview");
            const slide =
              kind === "presentation"
                ? /^#slide=(id\.[A-Za-z0-9_-]+)$/.exec(view.hash)
                : null;
            if (slide?.[1]) {
              view.searchParams.set("slide", slide[1]);
              view.hash = "";
            }
            if (view.href !== url.href) viewUrl = view.href;
          }
        }
      }
    } else if (url.hostname === "drive.google.com") {
      if (
        /^\/file\/d\/[A-Za-z0-9_-]+(?:\/|$)/.test(path) ||
        (path === "/open" && !!url.searchParams.get("id"))
      ) {
        kind = "file";
      }
    } else {
      service = "microsoft";
      if (
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sharepoint\.com$/.test(url.hostname)
      ) {
        const download =
          /\/download\.aspx(?:\/|$)/i.test(path) ||
          [...url.searchParams].some(
            ([name, value]) =>
              name.toLowerCase() === "download" && value === "1",
          );
        const shareCode = /^\/:([wxpb]):\/[^/]+(?:\/|$)/.exec(path)?.[1];
        if (!download) {
          if (/\/_layouts\/15\/(?:Doc2?|WopiFrame)\.aspx$/i.test(path)) {
            const file = searchParam(url.searchParams, "file")?.trim();
            const docKind = file
              ? fileKind(file)
              : shareCode
                ? sharingKinds[shareCode]
                : undefined;
            if (docKind) {
              kind = docKind;
              const site = path
                .replace(/^\/:[wxpb]:\/[^/]+/, "")
                .replace(/\/_layouts\/15\/(?:Doc2?|WopiFrame)\.aspx$/i, "")
                .toLowerCase();
              const sourcedoc = searchParam(url.searchParams, "sourcedoc")
                ?.trim()
                .replace(/^\{|\}$/g, "")
                .toLowerCase();
              if (sourcedoc) {
                docKey = `microsoft:${url.hostname}${site}:sourcedoc:${sourcedoc}`;
              } else if (file) {
                docKey = `microsoft:${url.hostname}${site}:file:${file.toLowerCase()}`;
              }
              const actions = [...url.searchParams]
                .filter(([name]) => name.toLowerCase() === "action")
                .map(([, value]) => value.toLowerCase());
              if (actions.length !== 1 || actions[0] !== "view") {
                const view = new URL(url);
                for (const name of [...view.searchParams.keys()]) {
                  if (name.toLowerCase() === "action") {
                    view.searchParams.delete(name);
                  }
                }
                view.searchParams.set("action", "view");
                viewUrl = view.href;
              }
            }
          } else if (shareCode) {
            kind = sharingKinds[shareCode];
          }
        }
      } else if (url.hostname === "onedrive.live.com") {
        if (
          !/^\/download(?:\.aspx)?(?:\/|$)/i.test(path) &&
          (url.searchParams.get("resid") || url.searchParams.get("cid"))
        ) {
          kind = "file";
        }
      } else if (url.hostname === "1drv.ms") {
        const sharing = /^\/([wxp])\/[^/]+(?:\/|$)/.exec(path);
        if (sharing?.[1]) kind = sharingKinds[sharing[1]];
      }
    }
    if (!kind || !fits(url.href) || !fits(link)) return null;
    if (viewUrl && !fits(viewUrl)) viewUrl = undefined;
    return {
      service,
      kind,
      key: docKey ?? link,
      url: link,
      ...(viewUrl ? { viewUrl } : {}),
    } satisfies OnlineDocument;
  } catch {
    return null;
  }
}
