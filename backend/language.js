const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const TAMIL_SCRIPT_GLOBAL = /[\u0B80-\u0BFF]/g
const LATIN_LETTERS_GLOBAL = /[A-Za-z]/g

/** Common Tanglish / Tamil-romanization cues. Used only for reply-language routing — Gemini understands meaning. */
const TANGLISH_HINTS =
  /\b(romba|rombaa|irukku|irukka|irukum|kashtam|kashtama|pudikkum|pudikkura|enna|epdi|eppadi|appa|amma|paiyan|paiyanukku|magal|magalukku|konjam|illa|illai|vendum|venum|panra|pannu|pannuvan|aana|anaa|appuram|seri|sari|nalla|nalla|unga|unakku|enakku|avan|aval|avanga|schoolku|classla|mathsla|drawing|ponnu|poradhhu)\b/i

/**
 * Check whether text contains any Tamil Unicode script characters.
 */
export function hasTamilScript(text) {
  return TAMIL_SCRIPT.test(String(text || ''))
}

/**
 * Check whether text is predominantly written in proper Tamil Unicode script
 * (not Latin-script Tanglish or English, while allowing occasional familiar
 * English educational terms like maths/science or a child's name).
 */
export function isProperTamilReply(text) {
  const sample = String(text || '').trim()
  if (!sample) return false
  const tamilChars = (sample.match(TAMIL_SCRIPT_GLOBAL) || []).length
  if (tamilChars < 2) return false
  const latinChars = (sample.match(LATIN_LETTERS_GLOBAL) || []).length
  const totalLetters = tamilChars + latinChars
  if (totalLetters === 0) return false
  const tamilRatio = tamilChars / totalLetters
  return tamilRatio >= 0.35
}

/**
 * Detect parent input style for reply routing.
 * Returns: 'ta' | 'tanglish' | 'en'
 */
export function detectParentLanguage(text) {
  const sample = String(text || '').trim()
  if (!sample) return 'en'
  if (TAMIL_SCRIPT.test(sample)) return 'ta'
  if (TANGLISH_HINTS.test(sample) || looksLikeTanglishLatin(sample)) return 'tanglish'
  return 'en'
}

/**
 * Resolve how Swotify should reply.
 * preferredLanguage 'en' (default UI) → always English.
 * preferredLanguage 'ta' → always Tamil script (understand Tamil script and Tanglish input).
 */
export function resolveReplyLanguage(text, preferredLanguage = 'en') {
  if (preferredLanguage === 'ta') return 'ta'
  return 'en'
}

function looksLikeTanglishLatin(sample) {
  // Latin text with Tamil-like suffixes common in Tanglish chats.
  if (!/^[A-Za-z0-9\s.,!?'"\-]+$/.test(sample)) return false
  return /(ukku|aagum|aayidum|la\b|ku\b|ah\b|unga\b)/i.test(sample) && sample.split(/\s+/).length >= 3
}
