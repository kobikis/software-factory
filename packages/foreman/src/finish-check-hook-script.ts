import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The finish-check hook as the Base image installs it: finish-check-stop-hook.ts
 * and every module it imports from this package (the Diff check, its
 * pattern worker, the evidence-map parser and what they use), bundled into
 * one file of plain Node with no dependencies. Built from the Foreman's own
 * source, so the hook and the Foreman make the same checks: no copied code.
 *
 * Each module's types are stripped (Node's `stripTypeScriptTypes`; the
 * package's source is erasable TypeScript only), and it becomes a function
 * scope that returns its exports, in dependency order; its imports from this
 * package read those, and its `node:` imports are hoisted to the top.
 *
 * Reads the source from disk (beside this file), so the package's index
 * doesn't export it: the docker adapter (agent-runner-sandcastle's
 * sandbox-images.ts) imports it by its subpath and bundles the hook into the
 * Base image's build context each time it builds that image, with the hook's
 * contents in the image's tag. No copy of the bundle is checked in.
 */
export function finishCheckHookScript(): string {
  const bundled = bundle(HOOK_ENTRY);
  return [
    "// The Software Factory's finish check: a Claude Code Stop hook. Installed by the sandbox image; don't edit.",
    `// Bundled from packages/foreman/src/${HOOK_ENTRY} and the modules it imports when the factory builds its Base image.`,
    ...bundled.nodeImports.map((specifier) => `import * as ${nodeAlias(specifier)} from "${specifier}";`),
    "",
    bundled.modules.join("\n\n"),
    "",
  ].join("\n");
}

/** The hook's own module, which the bundle runs. */
export const HOOK_ENTRY = "finish-check-stop-hook.ts";

const SOURCE_DIR = dirname(fileURLToPath(import.meta.url));

const IMPORT = /^import\s*(?:\{([^}]*)\}\s*from\s*)?"([^"]+)";?[^\S\n]*$/gm;
const EXPORT = /^export\s+((?:async\s+)?function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

interface Bundle {
  readonly nodeImports: string[];
  readonly modules: string[];
}

function bundle(entry: string): Bundle {
  const result: Bundle = { nodeImports: [], modules: [] };
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (file: string) => {
    if (done.has(file)) return;
    if (visiting.has(file)) throw new Error(`The finish-check hook's modules import each other in a cycle at ${file}.`);
    visiting.add(file);
    const source = readFileSync(join(SOURCE_DIR, file), "utf8");
    const code = compact(source, stripTypeScriptTypes(source));
    const exports: string[] = [];
    const body = code
      .replace(IMPORT, (_, names: string | undefined, specifier: string) => {
        const bindings = names === undefined ? "" : destructured(names);
        if (specifier.startsWith("node:")) {
          if (!result.nodeImports.includes(specifier)) result.nodeImports.push(specifier);
          return bindings === "" ? "" : `const ${bindings} = ${nodeAlias(specifier)};`;
        }
        if (!specifier.startsWith("./")) throw new Error(`The finish-check hook can't bundle ${specifier} (imported by ${file}): only this package's modules and node's.`);
        const dependency = normalize(join(dirname(file), specifier));
        visit(dependency);
        return bindings === "" ? "" : `const ${bindings} = ${moduleAlias(dependency)};`;
      })
      .replace(EXPORT, (_, kind: string, name: string) => {
        exports.push(name);
        return `${kind} ${name}`;
      });
    const left = /^(import|export)\b.*$/m.exec(body);
    if (left) throw new Error(`The finish-check hook can't bundle this line of ${file}: ${left[0]}`);
    const scope = file === entry ? body.trim() : `${body.trim()}\nreturn { ${exports.join(", ")} };`;
    result.modules.push(`// --- ${file} ---\n${file === entry ? `{\n${scope}\n}` : `const ${moduleAlias(file)} = (() => {\n${scope}\n})();`}`);
    visiting.delete(file);
    done.add(file);
  };
  visit(entry);
  return result;
}

/** `a, b as c` → `{ a, b: c }`. */
function destructured(names: string): string {
  const bindings = names
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "")
    .map((name) => name.replace(/\s+as\s+/, ": "));
  return bindings.length === 0 ? "" : `{ ${bindings.join(", ")} }`;
}

function moduleAlias(file: string): string {
  return `module_${file.replace(/\.ts$/, "").replace(/[^A-Za-z0-9]/g, "_")}`;
}

function nodeAlias(specifier: string): string {
  return specifier.replace(/[^A-Za-z0-9]/g, "_");
}

/**
 * The stripped code without the blanks Node left where the types were (it
 * keeps every position): each blanked character goes, with the spaces
 * between two of them, and a line left empty by them goes too. Comments,
 * strings and blank lines the source had stay as written.
 */
function compact(source: string, stripped: string): string {
  if (source.length !== stripped.length) return stripped;
  const blanked = (index: number) => source[index] !== stripped[index] && /\s/.test(stripped[index]!) && !/\s/.test(source[index]!);
  const lines: string[] = [];
  let start = 0;
  for (const original of source.split("\n")) {
    const end = start + original.length;
    let line = "";
    let touched = false;
    for (let index = start; index < end; index++) {
      if (blanked(index)) {
        touched = true;
        continue;
      }
      if (stripped[index] === " " || stripped[index] === "\t") {
        let before = index - 1;
        while (before >= start && (stripped[before] === " " || stripped[before] === "\t") && !blanked(before)) before--;
        let after = index + 1;
        while (after < end && (stripped[after] === " " || stripped[after] === "\t") && !blanked(after)) after++;
        if (before >= start && after < end && blanked(before) && blanked(after)) continue;
      }
      line += stripped[index];
    }
    start = end + 1;
    if (!touched) lines.push(line);
    else if (line.trim() !== "") lines.push(line.trimEnd());
  }
  return lines.join("\n");
}
