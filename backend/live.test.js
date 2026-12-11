import assert from 'node:assert/strict'
import test from 'node:test'
import 'dotenv/config'
import {
  DEFAULT_LIVE_MODEL,
  LIVE_WS_BASE_URL,
  buildLiveInstruction,
  createLiveRateLimiter,
  createLiveSessionToken,
  getLiveModel,
  isLiveConfigured,
  validateLiveSessionBody,
} from './live.js'

const student = {
  id: 'SW-2026-0315',
  name: 'Diya Krishnan',
  firstName: 'Diya',
  grade: 'Grade 1',
  section: 'Section A',
}

test('live configuration loads API key and targets gemini-3.8-live', () => {
  assert.equal(isLiveConfigured(), true)
  assert.equal(getLiveModel(), DEFAULT_LIVE_MODEL)
  assert.equal(getLiveModel(), 'gemini-3.8-live')
})

test('validateLiveSessionBody requires valid student details and ignores client-supplied model overrides', () => {
  assert.equal(validateLiveSessionBody({}).error, 'Student details are required.')
  assert.equal(validateLiveSessionBody({ student: { id: '1' } }).error, 'Student details are incomplete.')

  const validated = validateLiveSessionBody({
    student,
    model: 'some-other-model',
    uses: 999,
    observations: {
      interests: ['Drawing', 'Music'],
      strengths: 'Creative and observant',
      difficulties: 'Needs patience with maths',
      routines: 'Practices drawing after school',
      notes: ['Enjoys sketching animals'],
    },
  })
  assert.equal(validated.error, undefined)
  assert.equal(validated.student.name, 'Diya Krishnan')
  assert.deepEqual(validated.observations.interests, ['Drawing', 'Music'])
  assert.equal(validated.model, undefined)
  assert.equal(validated.uses, undefined)
})

test('buildLiveInstruction includes selected student context, observations, and Tamil/English/Tanglish guidance', () => {
  const instruction = buildLiveInstruction(student, {
    interests: ['Drawing'],
    difficulties: 'Finds maths tricky',
  })
  assert.match(instruction, /Diya Krishnan/)
  assert.match(instruction, /Grade 1 — Section A/)
  assert.match(instruction, /Interests: Drawing/)
  assert.match(instruction, /Difficulties: Finds maths tricky/)
  assert.match(instruction, /Tamil/)
  assert.match(instruction, /Tanglish/)
  assert.match(instruction, /English/)
  assert.match(instruction, /STRICT TURN-TAKING RULE/)
  assert.match(instruction, /STRICT STUDENT ISOLATION/)
  assert.equal(instruction.includes(process.env.GEMINI_API_KEY || '___none___'), false)
})

test('Diya, Arjun, and Ananya live instructions remain strictly isolated', () => {
  const diya = buildLiveInstruction(
    { id: 'SW-2026-0315', name: 'Diya Krishnan', firstName: 'Diya', grade: 'Grade 1', section: 'Section A' },
    { interests: ['Drawing'] },
  )
  const arjun = buildLiveInstruction(
    { id: 'SW-2026-0208', name: 'Arjun Krishnan', firstName: 'Arjun', grade: 'Grade 3', section: 'Section B' },
    { interests: ['Cricket'] },
  )
  const ananya = buildLiveInstruction(
    { id: 'SW-2026-0142', name: 'Ananya Krishnan', firstName: 'Ananya', grade: 'Grade 6', section: 'Section A' },
    { interests: ['Music'] },
  )

  assert.ok(diya.includes('Diya Krishnan') && !diya.includes('Arjun') && !diya.includes('Ananya'))
  assert.ok(arjun.includes('Arjun Krishnan') && !arjun.includes('Diya') && !arjun.includes('Ananya'))
  assert.ok(ananya.includes('Ananya Krishnan') && !ananya.includes('Diya') && !ananya.includes('Arjun'))
})

test('createLiveSessionToken locks token to gemini-3.8-live, uses=1, conservative VAD, and never leaks permanent API key', async () => {
  let capturedConfig = null
  const result = await createLiveSessionToken(
    { student, observations: { interests: ['Drawing'] } },
    {
      now: () => 1700000000000,
      createToken: async (config) => {
        capturedConfig = config
        return { name: 'auth_tokens/mock-ephemeral-token' }
      },
    },
  )

  assert.equal(capturedConfig.uses, 1)
  assert.equal(capturedConfig.liveConnectConstraints.model, 'gemini-3.8-live')
  assert.deepEqual(capturedConfig.liveConnectConstraints.config.responseModalities, ['AUDIO'])
  assert.equal(
    capturedConfig.liveConnectConstraints.config.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
    'START_SENSITIVITY_LOW',
  )
  assert.equal(
    capturedConfig.liveConnectConstraints.config.realtimeInputConfig.automaticActivityDetection.silenceDurationMs,
    800,
  )
  assert.ok(capturedConfig.liveConnectConstraints.config.systemInstruction.includes('Diya Krishnan'))
  assert.equal(result.token, 'auth_tokens/mock-ephemeral-token')
  assert.equal(result.model, 'gemini-3.8-live')
  assert.equal(result.wsBaseUrl, LIVE_WS_BASE_URL)
  assert.equal(JSON.stringify(result).includes(process.env.GEMINI_API_KEY || '___none___'), false)
})

test('live rate limiter enforces per-IP request cap', () => {
  const check = createLiveRateLimiter({ windowMs: 1000, max: 2 })
  assert.equal(check('127.0.0.1', 100), true)
  assert.equal(check('127.0.0.1', 200), true)
  assert.equal(check('127.0.0.1', 300), false)
  assert.equal(check('127.0.0.1', 1200), true)
  assert.equal(check('10.0.0.2', 300), true)
})
