import assert from 'node:assert/strict'
import test from 'node:test'
import { detectParentLanguage, hasTamilScript, isProperTamilReply, resolveReplyLanguage } from './language.js'

test('detects Tamil script', () => {
  assert.equal(detectParentLanguage('என் மகளுக்கு படிப்பில் ஆர்வம் குறைவாக இருக்கிறது.'), 'ta')
})

test('detects Tanglish without requiring Tamil script', () => {
  assert.equal(detectParentLanguage('En paiyanukku maths romba kashtama irukku.'), 'tanglish')
  assert.equal(detectParentLanguage('Avalukku drawing romba pudikkum.'), 'tanglish')
  assert.equal(detectParentLanguage('Avan science-la interested, but maths konjam difficult.'), 'tanglish')
})

test('detects clear English', () => {
  assert.equal(detectParentLanguage('My son enjoys science.'), 'en')
})

test('Tamil preferred mode always replies in Tamil', () => {
  assert.equal(resolveReplyLanguage('Avalukku drawing romba pudikkum.', 'ta'), 'ta')
  assert.equal(resolveReplyLanguage('என் மகள்', 'ta'), 'ta')
  assert.equal(resolveReplyLanguage('My son enjoys science.', 'ta'), 'ta')
  assert.equal(
    resolveReplyLanguage('En ponnu-ku drawing romba pudikkum. Aana maths konjam kashtama irukku.', 'ta'),
    'ta',
  )
})

test('default and English preference always reply in English', () => {
  assert.equal(resolveReplyLanguage('Avalukku drawing romba pudikkum.'), 'en')
  assert.equal(resolveReplyLanguage('Avalukku drawing romba pudikkum.', 'en'), 'en')
  assert.equal(resolveReplyLanguage('என் மகள்', 'en'), 'en')
})

test('detects the failing Tanglish regression message as Tanglish', () => {
  assert.equal(
    detectParentLanguage('En ponnu-ku drawing romba pudikkum. Aana maths konjam kashtama irukku.'),
    'tanglish',
  )
})

test('isProperTamilReply accepts proper Tamil Unicode script and rejects Tanglish', () => {
  assert.equal(hasTamilScript('வணக்கம்'), true)
  assert.equal(hasTamilScript('Diya Krishnan-nukku drawing romba pudikkum'), false)
  assert.equal(
    isProperTamilReply('தியா கிருஷ்ணனுக்கு ஓவியம் வரைவது மிகவும் பிடிக்கும். ஆனால் maths சற்று கஷ்டமாக இருக்கிறது.'),
    true,
  )
  assert.equal(
    isProperTamilReply('Diya Krishnan-nukku drawing romba pudikkum poradhhu romba nalla irukku.'),
    false,
  )
  assert.equal(
    isProperTamilReply('வணக்கம்! Diya-ku drawing romba pudikkum aana maths kashtama irukku.'),
    false,
  )
  assert.equal(isProperTamilReply('How is Diya doing with maths?'), false)
})
