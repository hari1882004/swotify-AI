const INTEREST_KEYWORDS = [
  ['drawing', 'Drawing'],
  ['sketch', 'Drawing'],
  ['paint', 'Painting'],
  ['cricket', 'Cricket'],
  ['football', 'Football'],
  ['soccer', 'Football'],
  ['music', 'Music'],
  ['sing', 'Music'],
  ['dance', 'Dance'],
  ['read', 'Reading'],
  ['book', 'Reading'],
  ['chess', 'Chess'],
  ['science', 'Science'],
  ['coding', 'Coding'],
  ['swim', 'Swimming'],
  ['story', 'Stories'],
]

export const TOPIC_COUNT = 4

export function openingMessage(student, language = 'en') {
  if (language === 'ta') {
    return `வணக்கம். நான் ${student.firstName} பற்றி உங்களிடம் கேட்டுத் தெரிந்துகொள்ள இங்கே இருக்கிறேன். நீங்கள் தட்டச்சு செய்யலாம் அல்லது மைக்ரோஃபோனைப் பயன்படுத்தலாம். வீட்டில் ${student.firstName}-க்கு என்ன பிடிக்கும்?`
  }
  return `Hello. I am here to listen about ${student.firstName}. You can type or use the microphone. What does ${student.firstName} enjoy doing the most at home?`
}

export function isOpeningOnlyThread(messages) {
  return Array.isArray(messages)
    && messages.length === 1
    && messages[0]?.role === 'assistant'
}

export function applyAnswer(insights, step, text) {
  const clean = text.trim().replace(/\s+/g, ' ')
  if (!reportsProfileFact(clean, step)) {
    return {
      ...insights,
      interests: [...insights.interests],
      notes: [...insights.notes],
    }
  }

  const next = {
    ...insights,
    interests: [...insights.interests],
    notes: [...insights.notes, clip(clean, 160)].slice(-5),
  }

  const keywordInterests = matchInterests(clean)
  next.interests = keywordInterests.reduce(addUnique, next.interests)

  if (step === 0 && keywordInterests.length === 0) {
    const phrases = phraseChips(clean).filter((phrase) => reportsProfileFact(phrase, 0))
    next.interests = phrases.reduce(addUnique, next.interests)
  }
  if (step === 1) next.strengths = clip(clean, 280)
  if (step === 2) next.routines = clip(clean, 280)
  if (step === 3) {
    next.difficulties = isNone(clean) ? 'No difficulties shared' : clip(clean, 280)
  }

  return next
}

function matchInterests(text) {
  const lower = text.toLowerCase()
  const found = []
  for (const [needle, label] of INTEREST_KEYWORDS) {
    if (lower.includes(needle) && !found.includes(label)) found.push(label)
  }
  return found
}

function phraseChips(text) {
  return text
    .split(/,| and | & /i)
    .map((part) => part.trim().replace(/[.!?]+$/, ''))
    .filter((part) => part.length > 1 && part.length <= 40)
    .slice(0, 4)
}

function addUnique(list, item) {
  const clean = item.trim()
  if (!clean) return list
  if (list.some((entry) => entry.toLowerCase() === clean.toLowerCase())) return list
  return [...list, clean]
}

const GREETINGS = new Set([
  'hi', 'hii', 'hiii', 'hiiii', 'hello', 'helloo', 'hey', 'heyy', 'hai', 'haai',
  'vanakkam', 'vanakam', 'namaste', 'namaskaram', 'namaskaaram',
  'good morning', 'good evening', 'good afternoon', 'good night',
  'hi there', 'hello there', 'hey there',
  'thanks', 'thank you', 'ok', 'okay', 'hmm', 'yes', 'yeah', 'yep',
  'வணக்கம்',
])

function reportsProfileFact(text, step) {
  if (isNone(text)) return step === 3
  if (isGreeting(text)) return false
  const words = normalized(text).split(' ').filter(Boolean)
  if (words.length === 0 || words.every((word) => GREETINGS.has(word))) return false
  return words.length >= 2 || matchInterests(text).length > 0
}

function isGreeting(text) {
  const value = normalized(text)
  if (!value) return true
  if (GREETINGS.has(value)) return true
  if (/^h+i+$/.test(value) || /^hello+$/.test(value) || /^hey+$/.test(value)) return true
  return false
}

function normalized(text) {
  return text.trim().toLowerCase().replace(/[!.,?]+/g, '').replace(/\s+/g, ' ')
}

function isNone(text) {
  return /^(no|nope|nothing|none|all good|no concerns?|no difficulties|we are fine|we're fine)\b/i.test(text)
}

function clip(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1).trim()}…`
}
