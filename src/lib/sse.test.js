import assert from 'node:assert/strict'
import test from 'node:test'
import { consumeSseBuffer } from './sse.js'

test('sse chunks append to one reply and ignore a partial block', () => {
  const first = consumeSseBuffer('event: chunk\ndata: {"text":"Hel"}\n\nevent: chunk\ndata: {"tex')
  assert.equal(first.events.length, 1)
  assert.equal(first.events[0].data.text, 'Hel')
  const second = consumeSseBuffer(`${first.rest}t":"lo"}\n\nevent: done\ndata: {}\n\n`)
  assert.equal(second.events.map((item) => item.event).join(','), 'chunk,done')
  assert.equal(`${first.events[0].data.text}${second.events[0].data.text}`, 'Hello')
})
