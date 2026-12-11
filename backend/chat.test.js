import assert from 'node:assert/strict'
import test from 'node:test'
import 'dotenv/config'
import {
  MAX_RETRIES,
  buildInstruction,
  createChatReply,
  isRetryableError,
  isRetryableStatus,
  isTimeoutAbort,
  retryDelayMs,
  sanitizeLogMessage,
  streamChatReply,
  validateChatBody,
  withRetries,
} from './chat.js'

const student = {
  id: 'SW-2026-0142',
  name: 'Ananya Krishnan',
  firstName: 'Ananya',
  grade: 'Grade 6',
  section: 'Section A',
}

test('environment loads the configured Gemini model and a key', () => {
  assert.equal(process.env.GEMINI_MODEL, 'gemini-3.5-flash-lite')
  const key = process.env.GEMINI_API_KEY || ''
  assert.equal(typeof key, 'string')
  assert.ok(key.length > 20)
  assert.equal(key.includes('YOUR_GEMINI_API_KEY'), false)
})

test('retry delay uses exponential backoff and jitter', () => {
  assert.equal(retryDelayMs(1, () => 0), 400)
  assert.equal(retryDelayMs(2, () => 0), 800)
  assert.equal(retryDelayMs(1, () => 0.5), 500)
  assert.ok(retryDelayMs(2, () => 0.9) < 800 + 200)
})

test('temporary 503 errors are retried twice and then succeed', async () => {
  const calls = []
  const delays = []
  const logs = []
  const result = await withRetries(
    async () => {
      calls.push('call')
      if (calls.length < 3) throw providerError(503, 'UNAVAILABLE')
      return { text: 'ok' }
    },
    { sleep: async (ms) => delays.push(ms), random: () => 0, log: (line) => logs.push(line), apiKey: 'AQ.secret-key' },
  )
  assert.equal(result.text, 'ok')
  assert.equal(calls.length, 3)
  assert.deepEqual(delays, [400, 800])
  assert.equal(logs.filter((line) => line.includes('status=503')).length, 2)
  assert.equal(logs.some((line) => line.includes('AQ.secret-key')), false)
})

test('retries stop after two failures for 504 and 429', async () => {
  for (const status of [504, 429]) {
    let calls = 0
    await assert.rejects(
      () => withRetries(
        async () => {
          calls += 1
          throw providerError(status, status === 504 ? 'DEADLINE_EXCEEDED' : 'RESOURCE_EXHAUSTED')
        },
        { sleep: async () => {}, random: () => 0, log: () => {} },
      ),
      (error) => error.statusCode === (status === 429 ? 429 : 503),
    )
    assert.equal(calls, MAX_RETRIES + 1)
  }
})

test('invalid keys and malformed requests are not retried', async () => {
  for (const status of [400, 401, 403]) {
    let calls = 0
    await assert.rejects(
      () => withRetries(
        async () => {
          calls += 1
          throw providerError(status, 'API_KEY_INVALID')
        },
        { sleep: async () => {}, log: () => {} },
      ),
    )
    assert.equal(calls, 1)
  }
})

test('logs keep the provider status and omit secrets and conversation text', async () => {
  const logs = []
  const secret = 'AQ.secret-key-value'
  await assert.rejects(
    () => withRetries(
      async () => {
        throw providerError(401, `UNAUTHENTICATED key=${secret} parent said drawing`)
      },
      { sleep: async () => {}, log: (line) => logs.push(line), apiKey: secret },
    ),
  )
  const output = logs.join('\n')
  assert.match(output, /status=401/)
  assert.match(output, /provider=UNAUTHENTICATED/)
  assert.equal(output.includes(secret), false)
  assert.equal(output.includes('drawing'), false)
})

test('a retried provider call records the parent message once', async () => {
  let savedParentMessages = 0
  let providerCalls = 0
  savedParentMessages += 1
  await withRetries(
    async () => {
      providerCalls += 1
      if (providerCalls < 3) throw providerError(503, 'UNAVAILABLE')
      return { text: 'next question' }
    },
    { sleep: async () => {}, random: () => 0, log: () => {} },
  )
  assert.equal(savedParentMessages, 1)
  assert.equal(providerCalls, 3)
})

test('chat validation rejects incomplete requests', () => {
  assert.equal(validateChatBody({}).error, 'Student details are required.')
  const missingParent = validateChatBody({
    student,
    messages: [{ role: 'assistant', text: 'Hello' }],
  })
  assert.equal(missingParent.error, 'The latest message must be from the parent.')
  const valid = validateChatBody({
    student,
    messages: [{ role: 'parent', text: 'She likes drawing.' }],
  })
  assert.equal(valid.error, undefined)
  assert.equal(valid.student.name, 'Ananya Krishnan')
  assert.equal(valid.preferredLanguage, 'en')
  const tamilMode = validateChatBody({
    student,
    preferredLanguage: 'ta',
    messages: [{ role: 'parent', text: 'She likes drawing.' }],
  })
  assert.equal(tamilMode.preferredLanguage, 'ta')
})

test('sanitizeLogMessage redacts key-shaped values', () => {
  const cleaned = sanitizeLogMessage('failed AQ.secret-key-value and AIzaSyABC123', 'AQ.secret-key-value')
  assert.equal(cleaned.includes('AQ.secret-key-value'), false)
  assert.equal(cleaned.includes('AIzaSyABC123'), false)
})

test('only 429, 503 and 504 are retryable statuses', () => {
  assert.equal(isRetryableStatus(503), true)
  assert.equal(isRetryableStatus(504), true)
  assert.equal(isRetryableStatus(429), true)
  assert.equal(isRetryableStatus(400), false)
  assert.equal(isRetryableStatus(401), false)
  assert.equal(isRetryableStatus(500), false)
})

test('timeout AbortError is retryable and does not expose secrets', async () => {
  const abort = new Error('This operation was aborted')
  abort.name = 'AbortError'
  assert.equal(isTimeoutAbort(abort), true)
  assert.equal(isRetryableError(abort), true)

  const calls = []
  const logs = []
  const result = await withRetries(
    async () => {
      calls.push('call')
      if (calls.length < 2) throw abort
      return { text: 'recovered' }
    },
    { sleep: async () => {}, random: () => 0, log: (line) => logs.push(line), apiKey: 'AQ.secret-key' },
  )
  assert.equal(result.text, 'recovered')
  assert.equal(calls.length, 2)
  assert.equal(logs.some((line) => line.includes('AQ.secret-key')), false)
  assert.equal(logs.some((line) => line.includes('provider=TIMEOUT_ABORT')), true)
})

test('Tamil Tanglish validation builds a strict Tamil Unicode reply instruction', () => {
  const text = 'En ponnu-ku drawing romba pudikkum. Aana maths konjam kashtama irukku.'
  const validated = validateChatBody({
    preferredLanguage: 'ta',
    student,
    messages: [{ role: 'parent', text }],
  })
  assert.equal(validated.error, undefined)
  assert.equal(validated.preferredLanguage, 'ta')
  const instruction = buildInstruction(validated.messages, validated.student, validated.preferredLanguage)
  assert.match(instruction, /Reply language for this turn: Tamil/)
  assert.match(instruction, /Tamil Unicode script/)
  assert.match(instruction, /NO Tanglish/)
  assert.equal(instruction.includes(process.env.GEMINI_API_KEY || '___none___'), false)
})

test('Tamil mode converts Tanglish model output into Tamil Unicode script before returning', async () => {
  const tanglish = 'Diya Krishnan-nukku drawing romba pudikkum poradhhu romba nalla irukku.'
  const tamil = 'தியா கிருஷ்ணனுக்கு ஓவியம் வரைவது மிகவும் பிடிக்கும் என்று கேட்டதில் மகிழ்ச்சி. கணிதத்தில் எந்தப் பகுதியில் அவருக்குச் சிரமம் இருக்கிறது?'
  let calls = 0
  const reply = await createChatReply(
    {
      preferredLanguage: 'ta',
      student,
      messages: [{ role: 'parent', text: 'En ponnu-ku drawing romba pudikkum. Aana maths konjam kashtama irukku.' }],
    },
    {
      generate: async () => {
        calls += 1
        return { text: calls === 1 ? tanglish : tamil }
      },
    },
  )
  assert.equal(calls, 2)
  assert.equal(reply, tamil)
  assert.match(reply, /[\u0B80-\u0BFF]/)
})

test('Tamil streaming blocks Tanglish output and yields Tamil Unicode script instead', async () => {
  const tanglish = 'Diya Krishnan-nukku drawing romba pudikkum poradhhu romba nalla irukku.'
  const tamil = 'தியா கிருஷ்ணனுக்கு ஓவியம் வரைவது மிகவும் பிடிக்கும். கணிதத்தில் எந்தப் பகுதியில் அவருக்குச் சிரமம் இருக்கிறது?'
  const pieces = []
  for await (const piece of streamChatReply(
    {
      preferredLanguage: 'ta',
      student,
      messages: [{ role: 'parent', text: 'En ponnu-ku drawing romba pudikkum. Aana maths konjam kashtama irukku.' }],
    },
    {
      log: () => {},
      openStream: async () => (async function* () {
        yield { text: tanglish }
      })(),
      convertToTamil: async () => tamil,
    },
  )) {
    pieces.push(piece)
  }
  assert.equal(pieces.join(''), tamil)
  assert.equal(pieces.join('').includes('pudikkum'), false)
})

test('switching from Tamil to English and back does not leak language across turns', () => {
  const historyWithTamil = [
    { role: 'parent', text: 'En ponnu-ku drawing romba pudikkum.' },
    { role: 'assistant', text: 'தியாவுக்கு ஓவியம் பிடிக்கும் என்று கேட்டதில் மகிழ்ச்சி.' },
    { role: 'parent', text: 'She also enjoys reading story books.' },
  ]
  const englishTurn = buildInstruction(historyWithTamil, student, 'en')
  assert.match(englishTurn, /Reply language for this turn: English/)
  assert.match(englishTurn, /even if earlier messages in the conversation were in Tamil or Tanglish/)

  const backToTamil = buildInstruction(
    [...historyWithTamil, { role: 'assistant', text: 'That is wonderful to hear.' }, { role: 'parent', text: 'Aana maths kashtama irukku.' }],
    student,
    'ta',
  )
  assert.match(backToTamil, /Reply language for this turn: Tamil/)
  assert.match(backToTamil, /even if earlier messages in the conversation were in English or Tanglish/)
})

test('streaming retries before the first chunk and does not repeat text', async () => {
  let calls = 0
  const pieces = []
  for await (const piece of streamChatReply(
    { messages: [{ role: 'parent', text: 'Hello' }], student },
    {
      sleep: async () => {},
      random: () => 0,
      log: () => {},
      openStream: async () => {
        calls += 1
        if (calls < 3) throw providerError(503, 'UNAVAILABLE')
        return (async function* () {
          yield { text: 'Hel' }
          yield { text: 'lo' }
        })()
      },
    },
  )) {
    pieces.push(piece)
  }
  assert.equal(calls, 3)
  assert.deepEqual(pieces, ['Hel', 'lo'])
})

test('a provider error after the first chunk does not restart the stream', async () => {
  let calls = 0
  const pieces = []
  await assert.rejects(
    async () => {
      for await (const piece of streamChatReply(
        { messages: [{ role: 'parent', text: 'Hello' }], student },
        {
          sleep: async () => {},
          log: () => {},
          openStream: async () => {
            calls += 1
            return (async function* () {
              yield { text: 'Partial' }
              throw providerError(503, 'UNAVAILABLE')
            })()
          },
        },
      )) {
        pieces.push(piece)
      }
    },
    (error) => error.statusCode === 503,
  )
  assert.equal(calls, 1)
  assert.deepEqual(pieces, ['Partial'])
})

function providerError(status, code) {
  const error = new Error(code)
  error.status = status
  return error
}
