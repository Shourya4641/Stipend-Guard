import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = dirname(fileURLToPath(import.meta.url));

const FORBIDDEN: Record<string, readonly string[]> = {
  // THE rule: the agent asks Guard to pay; it must never reach the key or the policy.
  agent: ["guard", "seller", "tools", "harness"],
  // Guard is the trust boundary: it needs nobody else's internals.
  guard: ["agent", "seller", "tools", "harness"],
  seller: ["agent", "guard", "tools", "harness"], // holds an address, never a key
  // Everyone imports shared/, so one bad import there would leak to every role.
  shared: ["agent", "guard", "seller", "tools", "harness"],
};

function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".ts")) out.push(full);
    }
  };
  walk(join(SRC, dir));
  return out;
}

function importSpecifiers(text: string): string[] {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(
    (m) => m[1]!,
  );
}

describe("role boundaries", () => {
  for (const [role, banned] of Object.entries(FORBIDDEN)) {
    for (const other of banned) {
      test(`${role}/ must not import ${other}/`, () => {
        for (const file of sources(role)) {
          for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
            assert.ok(
              !spec.includes(`${other}/`),
              `${file} imports "${spec}": roles are separate processes`,
            );
          }
        }
      });
    }
  }

  // Guards the guard: a mistyped folder name would make every check above scan nothing and pass.
  test("every guarded directory exists and has sources", () => {
    for (const dir of Object.keys(FORBIDDEN)) {
      assert.ok(sources(dir).length > 0, `src/${dir}/ is empty or missing`);
    }
  });
});
