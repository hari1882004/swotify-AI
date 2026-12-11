import assert from 'node:assert/strict'
import test from 'node:test'
import { describeVoices, nextSpeakable, pickVoice, speechSegments } from './speech.js'

test('streaming speech waits for a completed sentence', () => {
  const partial = nextSpeakable('Hello there', 0, false)
  assert.equal(partial.say, '')
  const sentence = nextSpeakable('Hello there. How are', 0, false)
  assert.equal(sentence.say, 'Hello there.')
  const rest = nextSpeakable('Hello there. How are', sentence.nextCount, true)
  assert.equal(rest.say, 'How are')
})

test('the same sentence is not spoken twice', () => {
  const first = nextSpeakable('One. Two.', 0, false)
  const second = nextSpeakable('One. Two.', first.nextCount, false)
  assert.equal(first.say, 'One.')
  assert.equal(second.say, 'Two.')
  const again = nextSpeakable('One. Two.', second.nextCount, true)
  assert.equal(again.say, '')
})

test('mixed Tamil and English are split by script', () => {
  const segments = speechSegments('Ananya drawing pannuva. அவளுக்கு பிடிக்கும்.')
  assert.deepEqual(segments.map((segment) => segment.lang), ['en-IN', 'ta-IN'])
})

test('voice choice prefers the requested language and gender', () => {
  const voices = [
    { name: 'Google UK English Female', lang: 'en-GB' },
    { name: 'Google UK English Male', lang: 'en-GB' },
    { name: 'Tamil Female', lang: 'ta-IN' },
  ]
  assert.equal(pickVoice(voices, 'ta-IN', 'female').name, 'Tamil Female')
  assert.equal(pickVoice(voices, 'en-IN', 'male').name, 'Google UK English Male')
  assert.equal(pickVoice([], 'ta-IN', 'female'), null)
  assert.deepEqual(describeVoices(voices), { tamil: 1, english: 2, female: true, male: true })
})
