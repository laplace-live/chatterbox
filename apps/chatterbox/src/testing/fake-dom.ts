/** Just enough DOM for Preact to mount and patch a component. */
export class FakeNode extends EventTarget {
  parentNode: FakeNode | null = null
  readonly childNodes: FakeNode[] = []
  /** A property on every node, so Preact sets a textarea's `value` the way it does in a browser. */
  value = ''

  constructor(
    readonly nodeType: number,
    readonly localName = '',
    public data = ''
  ) {
    super()
  }

  get ownerDocument() {
    return fakeDocument
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? []
    return siblings[siblings.indexOf(this) + 1] ?? null
  }

  get textContent(): string {
    return this.nodeType === 3 ? this.data : this.childNodes.map(child => child.textContent).join('')
  }

  insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode {
    if (ref && !this.childNodes.includes(ref)) throw notAChildError()
    const before = ref === node ? node.nextSibling : ref
    node.remove()
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node)
    node.parentNode = this
    return node
  }

  appendChild(node: FakeNode): FakeNode {
    return this.insertBefore(node, null)
  }

  removeChild(node: FakeNode): FakeNode {
    const at = this.childNodes.indexOf(node)
    if (at < 0) throw notAChildError()
    this.childNodes.splice(at, 1)
    node.parentNode = null
    return node
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  readonly attributes = new Map<string, string>()

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  /** The first descendant element named `tag`. */
  find(tag: string): FakeNode | undefined {
    for (const child of this.childNodes) {
      const found = child.localName === tag ? child : child.find(tag)
      if (found) return found
    }
  }

  has(tag: string): boolean {
    return this.find(tag) !== undefined
  }
}

function notAChildError(): DOMException {
  return new DOMException('The node is not a child of this node.', 'NotFoundError')
}

const fakeDocument = {
  createElementNS: (_namespace: string, tag: string) => new FakeNode(1, tag),
  createTextNode: (text: string) => new FakeNode(3, '', text),
}
