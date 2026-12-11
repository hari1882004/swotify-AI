import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyInsights } from '../data/students.js'
import { applyAnswer, isOpeningOnlyThread, openingMessage } from './conversation.js'

const student = { firstName: 'Ananya', name: 'Ananya Krishnan' }

test('opening message follows selected conversation language', () => {
  const english = openingMessage(student, 'en')
  const tamil = openingMessage(student, 'ta')
  assert.match(english, /Hello/)
  assert.equal(/[\u0B80-\u0BFF]/.test(english), false)
  assert.match(tamil, /வணக்கம்/)
  assert.equal(/[\u0B80-\u0BFF]/.test(tamil), true)
})

test('opening-only thread detection', () => {
  assert.equal(isOpeningOnlyThread([{ role: 'assistant', text: 'Hello' }]), true)
  assert.equal(
    isOpeningOnlyThread([
      { role: 'assistant', text: 'Hello' },
      { role: 'parent', text: 'Hi' },
    ]),
    false,
  )
})

test('greetings are not saved as profile facts', () => {
  for (const greeting of ['hi', 'hello', 'hii', 'vanakkam', 'hey', 'வணக்கம்', 'good morning']) {
    for (const step of [0, 1, 2, 3]) {
      const next = applyAnswer(emptyInsights(), step, greeting)
      assert.deepEqual(next.interests, [])
      assert.equal(next.strengths, '')
      assert.equal(next.difficulties, '')
      assert.equal(next.routines, '')
      assert.deepEqual(next.notes, [])
    }
  }
})

test('short replies without child information are not saved', () => {
  const next = applyAnswer(emptyInsights(), 1, 'ok thanks')
  assert.equal(next.strengths, '')
  assert.deepEqual(next.notes, [])
})

test('a real interest is saved', () => {
  const next = applyAnswer(emptyInsights(), 0, 'She loves drawing in the evening.')
  assert.deepEqual(next.interests, ['Drawing'])
  assert.equal(next.notes.length, 1)
})

test('an explicit none is saved only as a difficulty', () => {
  const difficulty = applyAnswer(emptyInsights(), 3, 'No')
  assert.equal(difficulty.difficulties, 'No difficulties shared')
  const interest = applyAnswer(emptyInsights(), 0, 'No')
  assert.deepEqual(interest.interests, [])
})
