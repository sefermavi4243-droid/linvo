// Loads the extension's browser scripts into a sandbox with minimal browser/chrome stubs.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export const EXT = fileURLToPath(new URL("..", import.meta.url));

export function load(...files) {
  const store = {};
  const ctx = {
    navigator: { language: "en-US" },
    chrome: {
      storage: {
        local: {
          get: (defaults, cb) => cb({ ...defaults, ...store }),
          set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
        },
      },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(readFileSync(EXT + f, "utf8"), ctx, { filename: f });
  return ctx;
}
