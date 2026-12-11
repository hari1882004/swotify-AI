import assert from 'node:assert/strict'
import test from 'node:test'
import 'dotenv/config'
import {
  PARENT_INTERVIEW_TOPICS,
  PARENT_QUESTIONS,
  PROFILE_DIMENSIONS,
  TEACHER_INTERVIEW_TOPICS,
  TEACHER_QUESTIONS,
  buildAssistanceInstruction,
  buildAssistanceLiveInstruction,
  createAssistanceLiveSessionToken,
  generateGrowthProfile,
  validateAssistanceChatBody,
  validateAssistanceLiveBody,
  validateProfileBody,
} from './assistance.js'

const student = {
  id: 'SW-2026-0315',
  name: 'Diya Krishnan',
  firstName: 'Diya',
  grade: 'Grade 1',
  section: 'Section A',
}

test('Swotify Assistance defines 10 dimensions, 12 parent questions, and 12 teacher questions', () => {
  assert.equal(PROFILE_DIMENSIONS.length, 10)
  assert.equal(PARENT_QUESTIONS.length, 12)
  assert.equal(TEACHER_QUESTIONS.length, 12)
})

test('validateAssistanceChatBody validates role, student, messages, and questionIndex', () => {
  assert.equal(validateAssistanceChatBody({ role: 'other', student }).error, 'Role must be parent or teacher.')
  const valid = validateAssistanceChatBody({
    role: 'teacher',
    student,
    preferredLanguage: 'en',
    questionIndex: 2,
    messages: [{ role: 'user', text: 'Diya is very creative during art class.' }],
  })
  assert.equal(valid.error, undefined)
  assert.equal(valid.role, 'teacher')
  assert.equal(valid.questionIndex, 2)
})

test('buildAssistanceInstruction tailors questions to Parent vs Teacher role', () => {
  const parentPrompt = buildAssistanceInstruction({
    role: 'parent',
    student,
    messages: [{ role: 'user', text: 'She is very curious and kind.' }],
    preferredLanguage: 'en',
    questionIndex: 1,
  })
  assert.match(parentPrompt, /Parent’s Perspective/)
  assert.match(parentPrompt, /What does your child genuinely love doing\?/)

  const teacherPrompt = buildAssistanceInstruction({
    role: 'teacher',
    student,
    messages: [{ role: 'user', text: 'She helps her classmates.' }],
    preferredLanguage: 'en',
    questionIndex: 1,
  })
  assert.match(teacherPrompt, /Teacher’s Perspective/)
  assert.match(teacherPrompt, /In which activities or situations does this student shine\?/)
})

test('validateProfileBody and generateGrowthProfile synthesize structured 360° profile JSON', async () => {
  assert.equal(
    validateProfileBody({ student, parentAnswers: [], teacherAnswers: [] }).error,
    'Share at least one parent or teacher observation before generating a profile.',
  )

  const validated = validateProfileBody({
    student,
    parentAnswers: [{ questionId: 'P1', dimension: 'Identity & Personality', questionTitle: 'What makes your child special?', answer: 'Very expressive and creative at home.' }],
    teacherAnswers: [{ questionId: 'T1', dimension: 'Identity & Personality', questionTitle: 'What makes this student stand out?', answer: 'Quiet in large groups but shines in art projects.' }],
  })
  assert.equal(validated.error, undefined)

  const profile = await generateGrowthProfile(validated, {
    generate: async () => ({
      text: JSON.stringify({
        whoIsThisChild: 'Diya is a creative and thoughtful learner.',
        naturalStrengths: ['Creativity', 'Expression'],
        learningPreferences: 'Learns well through visual and hands-on art projects.',
        academicDevelopment: [{ area: 'Art & Creativity', status: 'Observed strength' }],
        emotionalAndSocial: 'Expressive at home and warms up gradually in larger classroom groups.',
        whatMakesHappy: 'Creative art projects.',
        growthOpportunities: ['Build comfort speaking in small groups'],
        whatWorks: ['Appreciate creative effort', 'Use small-group sharing'],
        growthStory: 'Diya brings wonderful creativity at home and school.',
        perspectiveComparisons: [{
          area: 'Confidence',
          parentObservation: 'Very expressive at home',
          teacherObservation: 'Quiet in large groups',
          insight: 'Confidence varies across familiar and larger environments.',
          supportAction: 'Start with small-group sharing before whole-class speaking.',
        }],
      }),
    }),
  })

  assert.equal(profile.whoIsThisChild, 'Diya is a creative and thoughtful learner.')
  assert.deepEqual(profile.naturalStrengths, ['Creativity', 'Expression'])
  assert.equal(profile.perspectiveComparisons.length, 1)
  assert.equal(profile.perspectiveComparisons[0].area, 'Confidence')
})

test('Live Interview defines 6 Parent topics and 6 Teacher topics with isolated instructions', () => {
  assert.equal(PARENT_INTERVIEW_TOPICS.length, 6)
  assert.equal(TEACHER_INTERVIEW_TOPICS.length, 6)

  const parentInstr = buildAssistanceLiveInstruction({
    role: 'parent',
    student,
    preferredLanguage: 'ta',
    existingObservations: [],
  })
  assert.match(parentInstr, /Personality and strengths/)
  assert.match(parentInstr, /Dreams and growth support/)
  assert.match(parentInstr, /STRICT STUDENT & PERSPECTIVE ISOLATION/)
  assert.match(parentInstr, /STRICT TURN-TAKING RULE/)
  assert.match(parentInstr, /Tamil/)
  assert.match(parentInstr, /Tanglish/)
  assert.equal(parentInstr.includes('Arjun'), false)

  const teacherInstr = buildAssistanceLiveInstruction({
    role: 'teacher',
    student: { id: 'SW-2026-0208', name: 'Arjun Krishnan', firstName: 'Arjun', grade: 'Grade 3', section: 'Section B' },
    preferredLanguage: 'en',
    existingObservations: [{ dimension: 'Identity & Personality', answer: 'Helpful classmate' }],
  })
  assert.match(teacherInstr, /Classroom strengths/)
  assert.match(teacherInstr, /Progress and growth opportunities/)
  assert.match(teacherInstr, /Helpful classmate/)
  assert.equal(teacherInstr.includes('Diya'), false)
})

test('validateAssistanceLiveBody and createAssistanceLiveSessionToken enforce ephemeral token constraints', async () => {
  assert.equal(validateAssistanceLiveBody({ role: 'admin', student }).error, 'Role must be parent or teacher.')
  const validated = validateAssistanceLiveBody({ role: 'parent', student, preferredLanguage: 'ta' })
  assert.equal(validated.error, undefined)

  let captured = null
  const result = await createAssistanceLiveSessionToken(validated, {
    now: () => 1700000000000,
    createToken: async (cfg) => {
      captured = cfg
      return { name: 'auth_tokens/assistance-live-mock' }
    },
  })
  assert.equal(captured.uses, 1)
  assert.equal(captured.liveConnectConstraints.model, 'gemini-3.8-live')
  assert.equal(
    captured.liveConnectConstraints.config.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
    'START_SENSITIVITY_LOW',
  )
  assert.equal(result.token, 'auth_tokens/assistance-live-mock')
  assert.equal(JSON.stringify(result).includes(process.env.GEMINI_API_KEY || '___none___'), false)
})
