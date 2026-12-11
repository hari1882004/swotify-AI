import 'dotenv/config'
import { GoogleGenAI } from '@google/genai'
import { sanitizeLogMessage } from './chat.js'

const model = process.argv[2] || process.env.GEMINI_MODEL
const prompt = process.argv.slice(3).join(' ') || 'Reply with OK'
const apiKey = process.env.GEMINI_API_KEY || ''
const sdkVersion = '3.8.0'

if (!apiKey || !model) {
  console.log('result: failed')
  console.log('category: configuration')
  console.log('httpStatus: none')
  console.log('providerCode: none')
  console.log('latencyMs: 0')
  console.log('message: GEMINI_API_KEY or GEMINI_MODEL is missing')
  await finish(1)
  process.exit(process.exitCode)
}

const ai = new GoogleGenAI({
  apiKey,
  httpOptions: { timeout: 20000, retryOptions: { attempts: 1 } },
})

console.log(`sdk: @google/genai@${sdkVersion}`)
console.log('method: ai.models.generateContent')
console.log('response: response.text')
console.log(`model: ${model}`)

const started = performance.now()

try {
  const response = await ai.models.generateContent({
    model,
    contents: prompt,
  })
  const latencyMs = Math.round(performance.now() - started)
  const reply = typeof response.text === 'string' ? response.text.trim() : ''
  if (!reply) {
    console.log('result: failed')
    console.log('category: empty_response')
    console.log('httpStatus: 200')
    console.log('providerCode: none')
    console.log(`latencyMs: ${latencyMs}`)
    console.log('message: Gemini returned no text')
    await finish(1)
  } else {
    console.log('result: success')
    console.log('httpStatus: 200')
    console.log('providerCode: none')
    console.log(`latencyMs: ${latencyMs}`)
    console.log(`reply: ${reply.slice(0, 160)}`)
    await finish(0)
  }
} catch (err) {
  const latencyMs = Math.round(performance.now() - started)
  const httpStatus = Number(err.status) || 0
  const raw = sanitizeLogMessage(err.message, apiKey)
  const providerCode = readProviderCode(raw)
  console.log('result: failed')
  console.log(`category: ${classify(httpStatus, raw)}`)
  console.log(`httpStatus: ${httpStatus || 'none'}`)
  console.log(`providerCode: ${providerCode || 'none'}`)
  console.log(`latencyMs: ${latencyMs}`)
  console.log(`message: ${raw || 'no provider message'}`)
  await finish(1)
}

function readProviderCode(message) {
  const match = message.match(/"status"\s*:\s*"([A-Z_]+)"/)
  if (match) return match[1]
  const known = ['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'RESOURCE_EXHAUSTED', 'INVALID_ARGUMENT', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'API_KEY_INVALID']
  return known.find((code) => message.includes(code)) || ''
}

function classify(status, message) {
  if (status === 401 || status === 403 || /API_KEY_INVALID|UNAUTHENTICATED|PERMISSION_DENIED/.test(message)) {
    return 'api_key'
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(message)) return 'quota_or_rate_limit'
  if (status === 504 || /DEADLINE_EXCEEDED|TimeoutError|ETIMEDOUT|timed out/i.test(message)) return 'timeout'
  if (status === 503 || status === 500 || status === 502 || /UNAVAILABLE|high demand/i.test(message)) {
    return 'temporary_service'
  }
  return 'other'
}

async function finish(code) {
  process.exitCode = code
  await new Promise((resolve) => setTimeout(resolve, 300))
}
