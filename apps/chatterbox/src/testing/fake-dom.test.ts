import { describe, expect, test } from 'bun:test'

import { FakeNode } from './fake-dom'

const notFound = expect.objectContaining({ name: 'NotFoundError' })

/** A `div` holding one empty element per tag. */
function parentOf(...tags: string[]): FakeNode {
  const parent = new FakeNode(1, 'div')
  for (const tag of tags) parent.appendChild(new FakeNode(1, tag))
  return parent
}

const tagsOf = (parent: FakeNode) => parent.childNodes.map(child => child.localName)

describe('FakeNode', () => {
  test('removeChild throws for a node that is not a child, leaving the children alone', () => {
    const parent = parentOf('a', 'b')
    expect(() => parent.removeChild(new FakeNode(1, 'x'))).toThrow(notFound)
    expect(tagsOf(parent)).toEqual(['a', 'b'])
  })

  test('insertBefore throws for a reference node that is not a child, moving nothing', () => {
    const parent = parentOf('a', 'b')
    const other = parentOf('x')
    const [node] = other.childNodes
    expect(() => parent.insertBefore(node, new FakeNode(1, 'y'))).toThrow(notFound)
    expect(tagsOf(parent)).toEqual(['a', 'b'])
    expect(node.parentNode).toBe(other)
    expect(tagsOf(other)).toEqual(['x'])
  })

  test('insertBefore moves a node before a child or to the end, and leaves it in place before itself', () => {
    const parent = parentOf('a', 'b', 'c')
    const [a, b, c] = parent.childNodes
    parent.insertBefore(c, a)
    expect(tagsOf(parent)).toEqual(['c', 'a', 'b'])
    parent.insertBefore(c, null)
    expect(tagsOf(parent)).toEqual(['a', 'b', 'c'])
    parent.insertBefore(b, b)
    expect(tagsOf(parent)).toEqual(['a', 'b', 'c'])
    expect(b.parentNode).toBe(parent)
  })
})
