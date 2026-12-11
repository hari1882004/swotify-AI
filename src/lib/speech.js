const SENTENCE = /^[\s\S]*?[.!?।](?=\s|$)/

export function nextSpeakable(fullText, spokenCount, streamDone) {
  const safeCount = Math.min(Math.max(spokenCount, 0), fullText.length)
  const pending = fullText.slice(safeCount)
  if (!pending.trim()) return { say: '', nextCount: fullText.length }
  const match = pending.match(SENTENCE)
  if (match) {
    const gap = pending.slice(match[0].length).match(/^\s*/)
    return {
      say: match[0].trim(),
      nextCount: safeCount + match[0].length + (gap ? gap[0].length : 0),
    }
  }
  if (streamDone) return { say: pending.trim(), nextCount: fullText.length }
  return { say: '', nextCount: safeCount }
}

export function speechSegments(text) {
  const segments = []
  let current = ''
  let lang = ''
  const scriptOf = (char) => (/[\u0B80-\u0BFF]/.test(char) ? 'ta-IN' : 'en-IN')
  const isWord = (char) => /[\p{L}\p{N}]/u.test(char)

  const push = () => {
    const value = current.trim()
    if (value && /[\p{L}\p{N}]/u.test(value)) segments.push({ text: value, lang })
    current = ''
  }

  for (const char of text) {
    if (!isWord(char)) {
      if (current) current += char
      continue
    }
    const nextLang = scriptOf(char)
    if (current && nextLang !== lang) push()
    lang = nextLang
    current += char
  }
  push()
  return segments
}

export function voiceGender(name) {
  const value = String(name || '').toLowerCase()
  if (/female|woman|\bf\b|zira|samantha|sara|susan|heera|pallavi|veena/.test(value)) return 'female'
  if (/male|man|\bm\b|david|ravi|daniel|alex|mark|rishi/.test(value)) return 'male'
  return ''
}

export function pickVoice(voices, lang, gender) {
  const prefix = lang.slice(0, 2).toLowerCase()
  const sameLanguage = voices.filter((voice) => String(voice.lang || '').toLowerCase().startsWith(prefix))
  const pool = sameLanguage.length
    ? sameLanguage
    : voices.filter((voice) => String(voice.lang || '').toLowerCase().startsWith('en'))
  if (!pool.length) return null
  const gendered = pool.filter((voice) => voiceGender(voice.name) === gender)
  return gendered[0] || pool[0]
}

export function describeVoices(voices) {
  const tamil = voices.filter((voice) => String(voice.lang || '').toLowerCase().startsWith('ta'))
  const english = voices.filter((voice) => String(voice.lang || '').toLowerCase().startsWith('en'))
  const named = [...tamil, ...english]
  return {
    tamil: tamil.length,
    english: english.length,
    female: named.some((voice) => voiceGender(voice.name) === 'female'),
    male: named.some((voice) => voiceGender(voice.name) === 'male'),
  }
}
