import { isRecord } from '../lib/utils'

export interface VNodeLike {
  type: unknown
  key?: unknown
  props: Record<string, unknown>
}

/** Every element under `tree` that `match` accepts, in document order; component elements aren't rendered into. */
export function findVNodes(tree: unknown, match: (node: VNodeLike) => boolean): VNodeLike[] {
  if (Array.isArray(tree)) return tree.flatMap(child => findVNodes(child, match))
  if (!isRecord(tree) || !isRecord(tree.props)) return []
  const node = { type: tree.type, key: tree.key, props: tree.props }
  return [...(match(node) ? [node] : []), ...findVNodes(node.props.children, match)]
}
