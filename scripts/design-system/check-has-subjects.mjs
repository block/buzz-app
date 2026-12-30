#!/usr/bin/env node
/** A `:has()` further up a selector needs a subject that names what it styles.
 * When the last part matches any element (`> *`, `:first-child`, `> :not(img)`),
 * Chrome restyles whole subtrees, up to the whole window, on unrelated DOM
 * changes. Name the subject, or set a custom property on the `:has()` element.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const root = fileURLToPath(new URL("../../src", import.meta.url));

/** Splits outside brackets and quotes. */
function split(text, separator) {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (!depth && separator.test(char)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

const compounds = (selector) => split(selector, /[\s>+~]/);

/** The pseudo-classes of one compound, and what is left without them. */
function pseudos(compound) {
  const found = [];
  let rest = "";
  for (let i = 0; i < compound.length; i++) {
    if (compound[i] !== ":") {
      rest += compound[i];
      continue;
    }
    if (compound[i + 1] === ":") break; // A pseudo-element ends the compound.
    const name = compound.slice(i + 1).match(/^[\w-]+/)?.[0] ?? "";
    i += name.length;
    let args;
    if (compound[i + 1] === "(") {
      let depth = 0;
      let end = i + 1;
      for (; end < compound.length; end++) {
        if (compound[end] === "(") depth++;
        else if (compound[end] === ")" && !--depth) break;
      }
      args = compound.slice(i + 2, end);
      i = end;
    }
    found.push({ name, args });
  }
  return { rest: rest.replace(/^\*/, ""), found };
}

/** Whether a subject compound names what it matches. */
function named(compound) {
  const { rest, found } = pseudos(compound);
  if (rest) return true;
  return found.some(({ name, args }) => {
    if (name === "root") return true;
    if (!["is", "where", "global"].includes(name) || !args) return false;
    return split(args, /,/).every((branch) => named(compounds(branch).at(-1)));
  });
}

function broad(selector, hasAbove = false) {
  const parts = compounds(selector);
  const subject = parts.at(-1);
  const above =
    hasAbove || parts.slice(0, -1).some((part) => part.includes(":has("));
  // `:where(a b, c > d)` holds whole selectors; judge each on its own.
  const nested = pseudos(subject).found.find(
    ({ name, args }) =>
      (name === "is" || name === "where") &&
      args &&
      split(args, /,/).some((branch) => compounds(branch).length > 1),
  );
  if (nested && !pseudos(subject).rest)
    return split(nested.args, /,/).some((branch) => broad(branch, above));
  return above && !named(subject);
}

/** A rule's selectors with CSS nesting written out. */
function selectors(rule) {
  const own = split(rule.selector, /,/);
  let parent = rule.parent;
  while (parent && parent.type !== "rule") parent = parent.parent;
  if (!parent) return own;
  return selectors(parent).flatMap((outer) =>
    own.map((inner) =>
      inner.includes("&")
        ? inner.replaceAll("&", () => outer)
        : `${outer} ${inner}`,
    ),
  );
}

/** A rule that only holds nested rules emits no selector of its own. */
function declares(rule) {
  return rule.nodes.some(
    (node) =>
      node.type === "decl" ||
      (node.type === "atrule" &&
        (node.name === "apply" || node.nodes?.some((n) => n.type === "decl"))),
  );
}

const failures = [];
for (const entry of readdirSync(root, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile() || !entry.name.endsWith(".css")) continue;
  const path = join(entry.parentPath, entry.name);
  postcss
    .parse(readFileSync(path, "utf8"), { from: path })
    .walkRules((rule) => {
      if (!declares(rule)) return;
      for (const selector of selectors(rule))
        if (broad(selector.replace(/\/\*[\s\S]*?\*\//g, " ")))
          failures.push(
            `${relative(root, path)}:${rule.source.start.line}: ${selector.replace(/\s+/g, " ")}`,
          );
    });
}
if (failures.length) {
  console.error(
    `A selector continues past :has() to an element it does not name:\n${failures.join("\n")}`,
  );
  process.exitCode = 1;
} else {
  console.log("✓ :has() selectors: each names the element it styles");
}
