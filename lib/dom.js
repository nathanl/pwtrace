const { selectAll } = require("css-select");
const { Document, Element, Text } = require("domhandler");
const { UsageError } = require("./errors");

// Find elements in a snapshot tree with any CSS selector. Returns the same
// shape as findAllNodes, in document order. Invalid selectors throw a
// UsageError.
function selectNodes(html, selector) {
  const origin = new Map(); // domhandler Element -> snapshot array node
  const convert = (n) => {
    if (typeof n === "string") return new Text(n);
    if (!Array.isArray(n) || typeof n[0] !== "string") return null;
    const [tagName, attributes, ...children] = n;
    const attribs = {};
    for (const [k, v] of Object.entries(attributes || {})) {
      if (!k.startsWith("__playwright")) attribs[k] = String(v);
    }
    const kids = children.map(convert).filter(Boolean);
    const el = new Element(tagName.toLowerCase(), attribs, kids);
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

function toNodeObj(n) {
  const [tagName, attributes, ...children] = n;
  return {
    tag: tagName,
    attrs: attributes || {},
    text: children.find((c) => typeof c === "string") || "",
    html: n,
    children,
  };
}

function htmlArrayToString(node, options = {}) {
  const { indent = 0, maxDepth = 10, simplified = true } = options;

  if (typeof node === "string") {
    // Simplified output drops whitespace-only text (indentation in the
    // page's source) and indents the rest; --raw keeps text as recorded
    if (!simplified) return node;
    const text = node.trim();
    return text ? `${"  ".repeat(indent)}${text}` : "";
  }

  if (Array.isArray(node) && node.length === 2 && typeof node[0] === "number") {
    return "[ref]";
  }

  if (!Array.isArray(node) || node.length === 0) {
    return "";
  }

  const [tagName, attributes, ...children] = node;

  if (typeof tagName !== "string") {
    return "";
  }

  const tag = tagName.toLowerCase();
  const spaces = "  ".repeat(indent);

  // Playwright adds a <base href> to every snapshot; it isn't the page's
  if (simplified && tag === "base") return "";

  // The element the step acted on (only in action/after snapshots)
  const mark = isTarget(attributes) ? `  ${TARGET_MARK}` : "";

  const attrs = simplified ? simplifyAttributes(attributes) : attributes;
  const attrString = Object.entries(attrs || {})
    .filter(([key]) => !key.startsWith("__playwright"))
    .map(([key, val]) => {
      if (val === "") return key;
      if (typeof val === "string") return `${key}="${val}"`;
      return `${key}="${JSON.stringify(val)}"`;
    })
    .join(" ");

  const openTag = (attrString ? `<${tag} ${attrString}>` : `<${tag}>`) + mark;

  const selfClosingTags = ["input", "img", "br", "hr", "meta", "link"];
  const isSelfClosing = selfClosingTags.includes(tag);

  const bare = openTag.slice(0, openTag.length - mark.length);
  const oneLine = (inner) =>
    isSelfClosing
      ? `${spaces}${openTag}`
      : `${spaces}${bare}${inner}</${tag}>${mark}`;

  if (children.length === 0) return oneLine("");

  if (children.length === 1 && typeof children[0] === "string") {
    const text = children[0].trim();
    if (text.length < 50) return oneLine(text);
  }

  if (indent >= maxDepth) return oneLine("...");

  const childrenHtml = children
    .map((child) =>
      htmlArrayToString(child, { ...options, indent: indent + 1 }),
    )
    .filter(Boolean)
    .join("\n");

  if (!childrenHtml) return oneLine("");

  return `${spaces}${openTag}\n${childrenHtml}\n${spaces}</${tag}>`;
}

const TARGET_MARK = "<!-- ← target -->";

// Playwright marks the element an action targeted with
// __playwright_target__ ("" in newer traces, the call ID in older ones)
function isTarget(attrs) {
  return Boolean(attrs) && attrs.__playwright_target__ !== undefined;
}

function simplifyAttributes(attrs) {
  if (!attrs) return {};

  const keep = [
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
  ];
  const simplified = {};

  for (const key of keep) {
    if (attrs[key] !== undefined) {
      simplified[key] = attrs[key];
    }
  }

  return simplified;
}

function findAllNodes(node, predicate = null) {
  const results = [];

  function traverse(n) {
    if (!Array.isArray(n) || n.length < 2) {
      return;
    }

    const [tagName, attributes, ...children] = n;

    if (typeof tagName === "string") {
      const textContent = children.find((c) => typeof c === "string") || "";

      const nodeObj = {
        tag: tagName,
        attrs: attributes || {},
        text: textContent,
        html: n,
        children: children,
      };

      if (!predicate || predicate(tagName, attributes)) {
        results.push(nodeObj);
      }
    }

    for (const child of children) {
      traverse(child);
    }
  }

  traverse(node);
  return results;
}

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

// Accepts (tagName, attributes) as passed by findAllNodes' predicate, or a
// node object with { tag, attrs }
function isInteractive(tagOrNode, attrs) {
  const isNodeObj = tagOrNode && typeof tagOrNode === "object";
  const tagName = isNodeObj ? tagOrNode.tag : tagOrNode;
  const attributes = (isNodeObj ? tagOrNode.attrs : attrs) || {};
  if (typeof tagName !== "string") return false;

  const tag = tagName.toLowerCase();
  if (tag === "a") return attributes.href !== undefined;
  if (tag === "input") {
    return String(attributes.type || "").toLowerCase() !== "hidden";
  }
  if (["button", "select", "textarea"].includes(tag)) return true;

  const role = String(attributes.role || "").toLowerCase();
  return INTERACTIVE_ROLES.has(role);
}

const REDACTED = "<redacted>";

// Playwright records live form state in special attributes. Return a copy of
// the tree where those become ordinary value/checked/selected attributes,
// so the DOM shows what the user saw. Password values are redacted.
function applyLiveState(node) {
  if (!Array.isArray(node) || typeof node[0] !== "string") return node;
  const [tagName, attributes, ...children] = node;
  const out = [tagName];
  if (node.length > 1) {
    let attrs = attributes;
    if (attrs && typeof attrs === "object") {
      attrs = { ...attrs };
      const live = (name) => {
        const v = attrs[name];
        delete attrs[name];
        return v;
      };
      const value = live("__playwright_value_");
      const checked = live("__playwright_checked_");
      const selected = live("__playwright_selected_");
      if (value !== undefined) attrs.value = value;
      if (checked !== undefined) {
        if (checked === "true") attrs.checked = "";
        else delete attrs.checked;
      }
      if (selected !== undefined) {
        if (selected === "true") attrs.selected = "";
        else delete attrs.selected;
      }
      const isPassword =
        tagName.toLowerCase() === "input" &&
        String(attrs.type || "").toLowerCase() === "password";
      if (isPassword && attrs.value) attrs.value = REDACTED;
    }
    out.push(attrs);
  }
  for (const child of children) out.push(applyLiveState(child));
  return out;
}

module.exports = {
  selectNodes,
  applyLiveState,
  htmlArrayToString,
  isTarget,
  findAllNodes,
  isInteractive,
};
