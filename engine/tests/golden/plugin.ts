/**
 * Golden-scenario export (plan A1, item 4), the build half. Only loaded when
 * `RB_GOLDEN` is set (see vitest.config.ts); a normal test run never sees it.
 *
 * It appends a few lines to the engine's modules as the test run loads them,
 * without touching the files: `applyAction` and `legalActions` are rebound to
 * wrappers that call the original exactly once with the same arguments and
 * hand back its result untouched, telling `globalThis.__rbGolden` (set up by
 * `setup.ts`) what went in and what came out. Every other exported function
 * of a rules module gets the same pass-through wrapper, which only counts a
 * call the test made itself (what a test that records no scenario exercises
 * instead). With nothing listening the wrappers are a plain pass-through.
 *
 * `legalActions` tells the recorder it is running, because it tests every
 * candidate through `applyAction`: those probes are not moves anybody made.
 */
import type { Plugin } from "vite";

const ENGINE_SRC = /[\\/]engine[\\/]src[\\/](.+)\.ts(\?.*)?$/;
/** Not rules code: the UI, the CLI demo and the socket server. */
const SKIPPED = /^(ui|demo|server)[\\/]/;

const APPLY_HOOK = `
;{
  const __rbApply = applyAction;
  applyAction = function applyAction(state, action) {
    const golden = globalThis.__rbGolden;
    return golden === undefined ? __rbApply(state, action) : golden.apply(state, action, __rbApply);
  };
}
`;

const LEGAL_HOOK = `
;{
  const __rbLegal = legalActions;
  legalActions = function legalActions(state, playerId) {
    const golden = globalThis.__rbGolden;
    return golden === undefined ? __rbLegal(state, playerId) : golden.legal(state, playerId, __rbLegal);
  };
}
`;

/** A counting pass-through for one exported function declaration. */
const countHook = (module: string, name: string): string => `
;${name} = ((original) => function ${name}(...args) {
  const golden = globalThis.__rbGolden;
  return golden === undefined ? original.apply(this, args) : golden.enter(${JSON.stringify(`${module}.${name}`)}, original, this, args);
})(${name});
`;

export function goldenHooks(): Plugin {
  return {
    name: "rb-golden-hooks",
    enforce: "post",
    transform(code, id) {
      const match = ENGINE_SRC.exec(id);
      if (match === null) return undefined;
      const module = match[1]!.replace(/\\/g, "/");
      if (SKIPPED.test(module)) return undefined;
      let tail = "";
      for (const [, name] of code.matchAll(/^export\s+function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
        if (module === "actions" && name === "applyAction") tail += APPLY_HOOK;
        else if (module === "legal" && name === "legalActions") tail += LEGAL_HOOK;
        else tail += countHook(module, name!);
      }
      return tail === "" ? undefined : { code: code + tail, map: null };
    },
  };
}
