export const PARENT_QUESTIONS = [
  { id: 'P1', dimension: 'Identity & Personality', title: 'What makes your child special?' },
  { id: 'P2', dimension: 'Interests & Passions', title: 'What does your child genuinely love doing?' },
  { id: 'P3', dimension: 'Confidence & Communication', title: 'When does your child show the most confidence?' },
  { id: 'P4', dimension: 'Learning Style', title: 'How does your child prefer to learn something new?' },
  { id: 'P5', dimension: 'Academic Development', title: 'What happens when your child faces a difficult task or failure?' },
  { id: 'P6', dimension: 'Emotional Development', title: 'How does your child express emotions?' },
  { id: 'P7', dimension: 'Social Development', title: 'How does your child interact with others?' },
  { id: 'P8', dimension: 'Behaviour & Habits', title: 'What responsibilities does your child handle independently?' },
  { id: 'P9', dimension: 'Emotional Development', title: 'What situations make your child uncomfortable or less confident?' },
  { id: 'P10', dimension: 'Physical & Creative Development', title: 'What physical, creative, or practical abilities have you noticed?' },
  { id: 'P11', dimension: 'Aspirations & Support', title: 'What dreams or ambitions has your child expressed?' },
  { id: 'P12', dimension: 'Aspirations & Support', title: 'Three areas where the school could help your child grow this year' },
]

export const TEACHER_QUESTIONS = [
  { id: 'T1', dimension: 'Identity & Personality', title: 'What makes this student stand out in your classroom?' },
  { id: 'T2', dimension: 'Interests & Passions', title: 'In which activities or situations does this student shine?' },
  { id: 'T3', dimension: 'Learning Style', title: 'How does the student approach learning?' },
  { id: 'T4', dimension: 'Academic Development', title: 'What are the student’s strongest academic areas?' },
  { id: 'T5', dimension: 'Academic Development', title: 'Where does the student need additional learning support?' },
  { id: 'T6', dimension: 'Emotional Development', title: 'How does the student respond when something goes wrong?' },
  { id: 'T7', dimension: 'Social Development', title: 'How does the student interact with classmates?' },
  { id: 'T8', dimension: 'Confidence & Communication', title: 'How does the student express thoughts and communicate?' },
  { id: 'T9', dimension: 'Behaviour & Habits', title: 'What behavioural patterns have you noticed?' },
  { id: 'T10', dimension: 'Physical & Creative Development', title: 'Have you noticed creative, leadership, physical, or practical abilities?' },
  { id: 'T11', dimension: 'Academic Development', title: 'What positive development have you noticed over time?' },
  { id: 'T12', dimension: 'Aspirations & Support', title: 'Three growth opportunities for the coming months' },
]

export const PARENT_TOPICS = [
  { id: 'P-T1', title: 'Personality and strengths', dimension: 'Identity & Personality' },
  { id: 'P-T2', title: 'Interests and talents', dimension: 'Interests & Passions' },
  { id: 'P-T3', title: 'Learning preferences', dimension: 'Learning Style' },
  { id: 'P-T4', title: 'Emotions and challenges', dimension: 'Emotional Development' },
  { id: 'P-T5', title: 'Social behaviour and independence', dimension: 'Social Development' },
  { id: 'P-T6', title: 'Dreams and growth support', dimension: 'Aspirations & Support' },
]

export const TEACHER_TOPICS = [
  { id: 'T-T1', title: 'Classroom strengths', dimension: 'Identity & Personality' },
  { id: 'T-T2', title: 'Interests and activities', dimension: 'Interests & Passions' },
  { id: 'T-T3', title: 'Learning and academic abilities', dimension: 'Academic Development' },
  { id: 'T-T4', title: 'Learning challenges and resilience', dimension: 'Emotional Development' },
  { id: 'T-T5', title: 'Communication and social behaviour', dimension: 'Social Development' },
  { id: 'T-T6', title: 'Progress and growth opportunities', dimension: 'Aspirations & Support' },
]

export function getInterviewTopics(role) {
  return role === 'teacher' ? TEACHER_TOPICS : PARENT_TOPICS
}

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const TANGLISH_HINTS =
  /\b(romba|irukku|irukka|kashtam|kashtama|pudikkum|enna|epdi|eppadi|appa|amma|paiyan|magal|konjam|illa|vendum|venum|aana|seri|sari|nalla|unga|avan|aval|ponnu|vanakkam)\b/i

export function detectObservationLanguage(text) {
  const sample = String(text || '').trim()
  if (!sample) return 'en'
  if (TAMIL_SCRIPT.test(sample)) return 'ta'
  if (TANGLISH_HINTS.test(sample)) return 'tanglish'
  return 'en'
}

const TRIVIAL_NON_OBSERVATION =
  /^(hi+|hello+|hey+|ok+|okay|yes|yeah|yep|yup|no|nope|hmm+|uh+|um+|ah+|thanks|thank you|sure|fine|good|great|nice|vanakkam|namaste|sari|seri|aama|ama|illa|illai|வணக்கம்|சரி|ஆமா|ஆமாம்|இல்லை|நன்றி)[.!?\s]*$/i

export function isMeaningfulObservation(text) {
  const cleaned = String(text || '').trim()
  if (cleaned.length < 3) return false
  if (TRIVIAL_NON_OBSERVATION.test(cleaned)) return false
  return true
}

export function buildObservationRecord({
  studentId,
  perspective,
  conversationId,
  topic,
  questionId,
  questionTitle,
  originalResponse,
  timestamp = new Date().toISOString(),
}) {
  const cleaned = String(originalResponse || '').trim()
  return {
    studentId,
    perspective: perspective === 'teacher' ? 'teacher' : 'parent',
    conversationId,
    topic: topic?.title || 'General observation',
    dimension: topic?.dimension || 'Observation',
    questionId: questionId || topic?.id || '',
    questionTitle: questionTitle || topic?.title || 'Shared observation',
    originalResponse: cleaned,
    capturedObservation: cleaned,
    answer: cleaned,
    timestamp,
    capturedAt: timestamp,
    language: detectObservationLanguage(cleaned),
    sourceType: 'direct_observation',
  }
}

export function getAssistanceQuestions(role) {
  return role === 'teacher' ? TEACHER_QUESTIONS : PARENT_QUESTIONS
}

export function assistanceOpeningMessage(student, role = 'parent', language = 'en') {
  if (role === 'teacher') {
    if (language === 'ta') {
      return `வணக்கம் ஆசிரியர்! ${student.firstName}-இன் 360° வளர்ச்சிப் பதிவை உருவாக்க உங்கள் வகுப்பறை அவதானிப்புகள் மிகவும் மதிப்புமிக்கவை. இது மதிப்பீட்டுத் தேர்வு அல்ல — ${student.firstName}-ஐ நன்றாகப் புரிந்துகொள்ள ஒரு நட்பு உரையாடல். உங்கள் வகுப்பில் ${student.firstName}-ஐ தனித்துவமாகக் காட்டும் மூன்று நல்ல பண்புகள் என்ன?`
    }
    return `Hello Teacher! Thank you for helping build ${student.firstName}’s 360° Growth Profile. This isn’t a rating form — just a warm conversation about the child you observe every day. To begin, what makes ${student.firstName} stand out in your classroom, and what positive qualities do you genuinely appreciate?`
  }

  if (language === 'ta') {
    return `வணக்கம்! ஒவ்வொரு குழந்தையும் மதிப்பெண்களுக்கு அப்பாற்பட்ட தனித்துவமான கதை கொண்டவர்கள். ${student.firstName}-இன் 360° வளர்ச்சிப் பதிவை உருவாக்க உங்களுடன் பேசுவதில் மகிழ்ச்சி. முதலில், ${student.firstName}-ஐ மிகவும் சிறப்பாகக் காட்டும் மூன்று பண்புகள் என்ன?`
  }
  return `Hello! Every child has a story beyond marks, and we’d love to understand ${student.firstName} through your eyes at home. There are no right or wrong answers — just a friendly chat. To start, what makes ${student.firstName} special, and what three qualities do you appreciate most?`
}
