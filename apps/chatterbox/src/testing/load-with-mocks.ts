import { importFresh } from './bundle'

const ts = new Bun.Transpiler({ loader: 'ts' })
// Classic JSX onto the `h` stub below, so a component returns its element tree as plain objects; nothing renders.
const tsx = new Bun.Transpiler({
  loader: 'tsx',
  tsconfig: { compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment' } },
})
const jsxStub = {
  // Like Preact, positional children replace `props.children`; without any, children given as a prop stay.
  h: (type: unknown, props: object | null, ...children: unknown[]) => ({
    type,
    props: children.length > 0 ? { ...props, children } : { ...props },
  }),
  Fragment: 'Fragment',
}
let loads = 0

/** Import a fresh copy of `module` with every named import read from `deps[specifier]` (a missing one throws) and `globals` shadowing same-named globals; `.tsx` JSX builds `{ type, props }` trees. */
export async function loadWithMocks<T>(
  module: URL,
  deps: Record<string, unknown>,
  globals: Record<string, unknown> = {}
): Promise<T> {
  const key = `__loadWithMocks${++loads}`
  const scope = `globalThis[${JSON.stringify(key)}]`
  const isTsx = module.pathname.endsWith('.tsx')
  const js = (isTsx ? tsx : ts).transformSync(await Bun.file(module).text())
  const injected = js.replace(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["'];?/g, (_match, names, specifier) => {
    if (!(specifier in deps)) throw new Error(`Unmocked import: ${specifier}`)
    return `const {${names.replace(/\s+as\s+/g, ': ')}} = ${scope}.deps[${JSON.stringify(specifier)}];`
  })
  const scoped = isTsx ? { ...jsxStub, ...globals } : globals
  const prelude = `const {${Object.keys(scoped).join(', ')}} = ${scope}.globals;\n`
  Reflect.set(globalThis, key, { deps, globals: scoped })
  try {
    return await importFresh(prelude + injected)
  } finally {
    Reflect.deleteProperty(globalThis, key)
  }
}
