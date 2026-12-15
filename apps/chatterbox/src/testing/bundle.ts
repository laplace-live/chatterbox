let loads = 0

/** Bundle `entry` for Bun with `files` as virtual sources, resolving a specifier that matches a redirect filter to its path. */
export async function bundle(
  entry: string,
  files: Record<string, string>,
  redirects: [filter: RegExp, path: string][] = []
): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    files,
    target: 'bun',
    // The app's JSX settings sit in a referenced tsconfig Bun never reads, so TSX would otherwise compile for React.
    jsx: { runtime: 'automatic', importSource: 'preact' },
    plugins: [
      {
        name: 'redirects',
        setup(build) {
          for (const [filter, path] of redirects) build.onResolve({ filter }, () => ({ path }))
        },
      },
    ],
  })
  if (!result.success) throw new AggregateError(result.logs, `Failed to bundle ${entry}`)
  return result.outputs[0].text()
}

/** Import `code` as a new module instance; Bun caches modules by URL, so each call gets its own. */
export function importFresh<T>(code: string): Promise<T> {
  return import(`data:text/javascript;base64,${Buffer.from(`${code}\n// load ${++loads}`).toString('base64')}`)
}
