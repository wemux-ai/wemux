// Block markdown extraction does not need Postgres. Run: pnpm exec tsx --test apps/server/src/services/collab-doc-content.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import {
  appendDocBlocksToFragment,
  extractDocContentFromDoc,
  validateDocBlockInputs,
} from './collab-doc-service'

test('doc blocks round-trip checklist, table, image, inline marks and nested items', () => {
  const blocks = validateDocBlockInputs([
    { type: 'paragraph', text: 'plain *star*' },
    { type: 'check_list_item', text: 'done', checked: true },
    { type: 'table', text: '', rows: [['A', 'B'], ['1', '2']] },
    { type: 'image', text: 'cap', url: '/files/a.png' },
  ])
  const doc = new Y.Doc()
  appendDocBlocksToFragment(doc.getXmlFragment('prosemirror'), blocks)
  const group = doc.getXmlFragment('prosemirror').toArray()[0]
  assert.ok(group instanceof Y.XmlElement)
  const container = (group as Y.XmlElement).toArray()[0] as Y.XmlElement
  const inner = container.toArray().find((child) => child instanceof Y.XmlElement && child.nodeName.toLowerCase() !== 'blockgroup') as Y.XmlElement
  const text = inner.toArray().find((child) => child instanceof Y.XmlText) as Y.XmlText
  text.applyDelta([{ retain: 6 }, { retain: 6, attributes: { bold: {} } }])
  const nested = new Y.XmlElement('blockGroup')
  const child = new Y.XmlElement('blockContainer')
  child.setAttribute('id', 'child')
  const childParagraph = new Y.XmlElement('paragraph')
  const childText = new Y.XmlText()
  childText.insert(0, 'nested')
  childParagraph.insert(0, [childText])
  child.insert(0, [childParagraph])
  nested.insert(0, [child])
  container.insert(container.length, [nested])

  const content = extractDocContentFromDoc(doc)
  assert.equal(content.blocks[0]?.text, 'plain *star*')
  assert.ok(content.markdown.includes('plain **\\*star\\***'))
  assert.match(content.markdown, /- \[x\] done/)
  assert.match(content.markdown, /\| A \| B \|/)
  assert.match(content.markdown, /\| 1 \| 2 \|/)
  assert.ok(content.markdown.includes('![cap](/files/a.png)'))
  assert.match(content.markdown, /\n  nested/)
  assert.equal(content.blocks.find((block) => block.text === 'nested')?.type, 'paragraph')
  assert.throws(() => validateDocBlockInputs([{ type: 'image', text: 'x', url: 'javascript:alert(1)' }]), /url must be an http/)
})
