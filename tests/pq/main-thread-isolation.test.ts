// The PQ engines (@noble/post-quantum, hqc5.wasm and its wrapper, the hybrid KEM
// combiner) may load only inside the PQ Worker. This walks the static import graph
// from each browser entry point and proves none of them is reachable.
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { describe, expect, it } from "vitest"

const REPOSITORY_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const SOURCE_ROOT = join(REPOSITORY_ROOT, "src")
const RESOLUTION_SUFFIXES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
const NOBLE_POST_QUANTUM = "@noble/post-quantum"
const WORKER_ONLY_MODULES = [
  "src/crypto/pq/hqc5-wasm-bytes.ts",
  "src/crypto/pq/hybrid-kem.ts",
  "src/crypto/pq/provider-hqc.ts",
  "src/crypto/pq/provider-noble.ts",
  "src/crypto/pq/wasm/hqc5.wasm",
  "src/workers/pq-crypto.worker.ts",
]

// Runtime imports only: `import type` / `export type` are erased by the build, and
// `new Worker(new URL(...))` is not an import, so a Worker entry point and everything
// it loads stay in the Worker's own scope.
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true) {
      specifiers.push((node.moduleSpecifier as ts.StringLiteral).text)
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier !== undefined
    ) {
      specifiers.push((node.moduleSpecifier as ts.StringLiteral).text)
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const [argument] = node.arguments
      // An import() the walk cannot read would hide its target: refuse it instead.
      if (argument === undefined || !ts.isStringLiteralLike(argument)) {
        throw new Error(`${relative(REPOSITORY_ROOT, file)}: non-literal import()`)
      }
      specifiers.push(argument.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

function resolveLocal(from: string, specifier: string): string {
  const path = specifier.split("?")[0]!
  const base = path.startsWith("@/")
    ? join(SOURCE_ROOT, path.slice(2))
    : resolve(dirname(from), path)
  for (const suffix of RESOLUTION_SUFFIXES) {
    const candidate = base + suffix
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  throw new Error(`${relative(REPOSITORY_ROOT, from)}: cannot resolve ${specifier}`)
}

function reachable(entry: string): {
  modules: string[]
  packages: string[]
  specifiers: string[]
} {
  const files = new Set<string>()
  const packages = new Set<string>()
  const specifiers = new Set<string>()
  const pending = [join(REPOSITORY_ROOT, entry)]
  while (pending.length > 0) {
    const file = pending.pop()!
    if (files.has(file)) continue
    files.add(file)
    if (!/\.[cm]?[jt]sx?$/u.test(file)) continue // CSS, WASM and other assets import nothing.
    for (const specifier of runtimeSpecifiers(file)) {
      specifiers.add(specifier)
      if (specifier.startsWith("@/") || specifier.startsWith(".")) {
        pending.push(resolveLocal(file, specifier))
      } else {
        packages.add(specifier)
      }
    }
  }
  return {
    modules: [...files]
      .map((file) => relative(REPOSITORY_ROOT, file).replaceAll("\\", "/"))
      .sort(),
    packages: [...packages].sort(),
    specifiers: [...specifiers].sort(),
  }
}

function workerOnlyReach(entry: string): string[] {
  const reach = reachable(entry)
  return [
    ...reach.packages.filter(
      (name) => name === NOBLE_POST_QUANTUM || name.startsWith(`${NOBLE_POST_QUANTUM}/`),
    ),
    ...reach.modules.filter((module) => WORKER_ONLY_MODULES.includes(module)),
    ...reach.specifiers.filter((specifier) => specifier.includes("hqc5.wasm")),
  ]
}

describe("PQ engine main-thread isolation", () => {
  it("finds every PQ engine from the Worker entry point, proving the walk can see them", () => {
    expect(workerOnlyReach("src/workers/pq-crypto.worker.ts")).toEqual(
      expect.arrayContaining([
        "@noble/post-quantum/ml-kem.js",
        "@noble/post-quantum/slh-dsa.js",
        ...WORKER_ONLY_MODULES,
        "@/crypto/pq/wasm/hqc5.wasm?url",
      ]),
    )
  })

  it("keeps every PQ engine off the PWA main thread", () => {
    // The main thread does reach the module that starts the Worker; the boundary is
    // the Worker's own scope, not an absence of PQ code.
    expect(reachable("src/main.tsx").modules).toContain("src/crypto/pq/worker-client.ts")
    expect(workerOnlyReach("src/main.tsx")).toEqual([])
  })

  it("keeps every PQ engine out of the isolated relay", () => {
    expect(workerOnlyReach("src/relay/main.tsx")).toEqual([])
  })
})
