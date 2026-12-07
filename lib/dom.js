// DOM snapshots: Playwright records each element as [tagName, attrs,
// ...children], with text nodes as strings
const { selectAll } = require("css-select");
const { Document, Element, Text } = require("domhandler");
const { UsageError } = require("./errors");
const { REDACTED } = require("./sanitize");

const TARGET_MARK = "<!-- ← target -->";
const SELF_CLOSING_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);

// Attributes shown in the simplified DOM
const KEPT_ATTRIBUTES = [
  "id",
  "class",
  "name",
  "type",
  "disabled",
  "href",
  "src",
  "value",
  "placeholder",
  "required",
  "checked",
  "selected",
  "role",
  "aria-label",
  // Test IDs, which tests often locate elements by
  "data-testid",
  "data-test-id",
  "data-test",
  "data-qa",
  "data-cy",
];

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "combobox",
  "textbox",
  "searchbox",
  "slider",
]);

const isPlaywrightAttr = (name) => name.startsWith("__playwright");

// An element as listed by findAllNodes and selectNodes
function toNodeObj(n) {
  const [tag, attrs, ...children] = n;
  return {
    tag,
    attrs: attrs || {},
    text: children.find((c) => typeof c === "string") || "",
    html: n,
    children,
  };
}

// Every element in document order, or those matching predicate(nodeObj)
function findAllNodes(node, predicate = () => true) {
  const results = [];
  const visit = (n) => {
    if (!Array.isArray(n)) return;
    if (typeof n[0] === "string") {
      const obj = toNodeObj(n);
      if (predicate(obj)) results.push(obj);
    }
    n.slice(2).forEach(visit);
  };
  visit(node);
  return results;
}

// Elements matching any CSS selector, in document order. Invalid selectors
// throw a UsageError.
function selectNodes(html, selector) {
  const origin = new Map(); // domhandler Element -> snapshot node
  const convert = (n) => {
    if (typeof n === "string") return new Text(n);
    if (!Array.isArray(n) || typeof n[0] !== "string") return null;
    const [tagName, attrs, ...children] = n;
    const attribs = Object.fromEntries(
      Object.entries(attrs || {})
        .filter(([k]) => !isPlaywrightAttr(k))
        .map(([k, v]) => [k, String(v)]),
    );
    const el = new Element(
      tagName.toLowerCase(),
      attribs,
      children.map(convert).filter(Boolean),
    );
    origin.set(el, n);
    return el;
  };
  const link = (node) => {
    (node.children || []).forEach((child, i, all) => {
      child.parent = node;
      child.prev = all[i - 1] || null;
      child.next = all[i + 1] || null;
      link(child);
    });
  };
  const top = convert(html);
  const doc = new Document(top ? [top] : []);
  link(doc);

  let matches;
  try {
    matches = selectAll(selector, doc);
  } catch (err) {
    throw new UsageError(`Invalid CSS selector "${selector}": ${err.message}`);
  }
  return matches.map((el) => toNodeObj(origin.get(el)));
}

// Render a snapshot node as indented HTML. Simplified output (the default)
// keeps only KEPT_ATTRIBUTES, drops whitespace-only text and Playwright's
// <base>, and marks the element the step acted on; --raw keeps everything.
function htmlArrayToString(node, options = {}) {
  const { indent = 0, maxDepth = 10, simplified = true } = options;
  const spaces = "  ".repeat(indent);

  if (typeof node === "string") {
    if (!simplified) return node;
    const text = node.trim();
    return text ? `${spaces}${text}` : "";
  }
  if (Array.isArray(node) && node.length === 2 && typeof node[0] === "number") {
    return "[ref]";
  }
  if (!Array.isArray(node) || typeof node[0] !== "string") return "";

  const [tagName, attributes, ...children] = node;
  const tag = tagName.toLowerCase();
  // Playwright adds a <base href> to every snapshot; it isn't the page's
  if (simplified && tag === "base") return "";

  const attrs = simplified ? simplifyAttributes(attributes) : attributes;
  const attrString = Object.entries(attrs || {})
    .filter(([key]) => !isPlaywrightAttr(key))
    .map(([key, val]) => {
      if (val === "") return key;
      return `${key}="${typeof val === "string" ? val : JSON.stringify(val)}"`;
    })
    .join(" ");
  const openTag = attrString ? `<${tag} ${attrString}>` : `<${tag}>`;
  // The element the step acted on (only in action/after snapshots)
  const mark = isTarget(attributes) ? `  ${TARGET_MARK}` : "";

  const oneLine = (inner) =>
    SELF_CLOSING_TAGS.has(tag)
      ? `${spaces}${openTag}${mark}`
      : `${spaces}${openTag}${inner}</${tag}>${mark}`;

  if (children.length === 0) return oneLine("");
  if (children.length === 1 && typeof children[0] === "string") {
    const text = children[0].trim();
    if (text.length < 50) return oneLine(text);
  }
  if (indent >= maxDepth) return oneLine("...");

  const inner = children
    .map((child) =>
      htmlArrayToString(child, { ...options, indent: indent + 1 }),
    )
    .filter(Boolean)
    .join("\n");
  if (!inner) return oneLine("");
  return `${spaces}${openTag}${mark}\n${inner}\n${spaces}</${tag}>`;
}

// Playwright marks the element an action targeted with
// __playwright_target__ in the action's own snapshots
function isTarget(attrs) {
  return Boolean(attrs) && attrs.__playwright_target__ !== undefined;
}

function simplifyAttributes(attrs) {
  return Object.fromEntries(
    KEPT_ATTRIBUTES.filter((key) => attrs?.[key] !== undefined).map((key) => [
      key,
      attrs[key],
    ]),
  );
}

// Takes a node object ({ tag, attrs }), as findAllNodes lists them
function isInteractive({ tag: tagName, attrs = {} }) {
  if (typeof tagName !== "string") return false;
  const tag = tagName.toLowerCase();
  if (tag === "a") return attrs.href !== undefined;
  if (tag === "input")
    return String(attrs.type || "").toLowerCase() !== "hidden";
  if (["button", "select", "textarea"].includes(tag)) return true;
  return INTERACTIVE_ROLES.has(String(attrs.role || "").toLowerCase());
}

function isPasswordInput(tagName, attrs) {
  return (
    String(tagName).toLowerCase() === "input" &&
    String(attrs?.type || "").toLowerCase() === "password"
  );
}

// Playwright records live form state in special attributes. Return a copy of
// the tree where those become ordinary value/checked/selected attributes,
// so the DOM shows what the user saw. Password values are redacted.
function applyLiveState(node) {
  if (!Array.isArray(node) || typeof node[0] !== "string") return node;
  const [tagName, attributes, ...children] = node;
  const out = [tagName];
  if (node.length > 1) {
    out.push(
      attributes && typeof attributes === "object"
        ? liveAttributes(tagName, attributes)
        : attributes,
    );
  }
  return out.concat(children.map(applyLiveState));
}

function liveAttributes(tagName, attributes) {
  const {
    __playwright_value_: value,
    __playwright_checked_: checked,
    __playwright_selected_: selected,
    ...attrs
  } = attributes;
  if (value !== undefined) attrs.value = value;
  // "true" sets a boolean attribute; anything else clears it
  for (const [name, state] of [
    ["checked", checked],
    ["selected", selected],
  ]) {
    if (state === "true") attrs[name] = "";
    else if (state !== undefined) delete attrs[name];
  }
  if (isPasswordInput(tagName, attrs) && attrs.value) attrs.value = REDACTED;
  return attrs;
}

module.exports = {
  selectNodes,
  applyLiveState,
  htmlArrayToString,
  isTarget,
  isPasswordInput,
  findAllNodes,
  isInteractive,
};
