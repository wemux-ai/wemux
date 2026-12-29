import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChatSessionSidebar } from './chat-session-sidebar'

test('Agent and DM targets render no middle session column, new-session button, or child-session rows', () => {
  for (const selectedTarget of [{ kind: 'agent' as const, id: 'ceo' }, { kind: 'dm' as const, id: 'user-2' }]) {
    const markup = renderToStaticMarkup(
      <ChatSessionSidebar
        controller={{} as never}
        groupState={{} as never}
        dmState={{} as never}
        selectedTarget={selectedTarget}
        language="zh"
      />,
    )
    assert.equal(markup, '')
  }
})
