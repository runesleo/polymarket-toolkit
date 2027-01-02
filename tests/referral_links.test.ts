import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const docs = readdirSync(resolve(root, "docs"), { recursive: true })
  .filter(file => /\.mdx?$/i.test(file))
  .map(file => `docs/${file}`);
const attribution = {
  r: "githuball",
  via: "runes-leo",
  utm_source: "github",
  utm_content: "polymarket-toolkit",
};

function signupLinks(file: string) {
  const text = readFileSync(resolve(root, file), "utf8")
    .replace(/<!--[\s\S]*?-->/g, comment => comment.replace(/[^\n]/g, " "));
  const lines = text.split(/\r?\n/);
  const links = [];
  for (const [i, line] of lines.entries()) {
    // Include plain URLs in the builder guide as well as Markdown links.
    for (const [raw] of line.matchAll(/https?:\/\/(?:www\.)?polymarket\.com\b[^\s)<>"'`\]]*/gi)) {
      const url = new URL(raw.replaceAll("&amp;", "&"));
      // Classify by destination even if every tracking parameter was removed.
      if (!/^\/(?:signup|register)?\/?$/i.test(url.pathname)) continue;
      const nearby = lines.slice(Math.max(0, i - 2), i + 3).join("\n")
        .replace(/https?:\/\/[^\s)>]+/gi, "");
      links.push({ file, url, nearby, location: `${file}:${i + 1}` });
    }
  }
  return links;
}

const files = ["README.md", "README.zh.md", ...docs];
const links = files.flatMap(signupLinks);

test("both READMEs and the builder guide retain Polymarket signup links", () => {
  for (const file of ["README.md", "README.zh.md", "docs/builder-attribution.md"]) {
    assert.ok(links.some(link => link.file === file), `Missing signup link in ${file}`);
  }
});

test("every signup URL uses the same referral and campaign parameters exactly once", () => {
  for (const { url, location } of links) {
    assert.equal(url.origin, "https://polymarket.com", location);
    for (const [name, value] of Object.entries(attribution)) {
      assert.deepEqual(url.searchParams.getAll(name), [value], `${location} ${name}`);
    }
  }
});

test("every signup link discloses the affiliate relationship within two lines", () => {
  for (const { nearby, location } of links) {
    assert.match(nearby, /\baffiliate\b|返佣/i, location);
    assert.match(nearby, /author may earn|作者可能获得返佣/i, location);
  }
});

test("both READMEs explain cost and independence of the MIT toolkit near the links", () => {
  for (const [file, cost, independence] of [
    ["README.md", /no extra cost/i, /does not affect the MIT toolkit/i],
    ["README.zh.md", /无需支付额外费用/, /不影响 MIT 工具箱/],
  ] as const) {
    const contexts = links.filter(link => link.file === file).map(link => link.nearby);
    assert.ok(contexts.some(text => cost.test(text)), `${file} signup cost`);
    assert.ok(contexts.some(text => independence.test(text)), `${file} toolkit independence`);
  }
});
