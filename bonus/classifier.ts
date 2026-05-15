/**
 * GlassLink G1 — Bonus Feature: Voice Intent Classifier
 * Option B: Classify text into 5 intents across 3+ languages
 *
 * Supported intents: capture | exit | wake | chat | none
 * Supported languages: English, Hindi (हिन्दी), Telugu (తెలుగు)
 *
 * Architecture:
 *  1. Language detection via Unicode script range analysis
 *  2. Keyword-based intent matching per language (fast, zero-latency)
 *  3. Fuzzy/stemmed fallback for English variants
 *  4. Confidence scoring based on keyword weight + match quality
 *
 * Design decisions:
 *  - Zero external dependencies: no ML model, no API call
 *  - Sub-millisecond latency: pure in-memory lookup
 *  - Extensible: add languages by adding entries to INTENT_MAP
 *  - Trade-off: keyword matching < LLM accuracy, but works fully offline
 *    and is deterministic (testable, debuggable)
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export type Intent = 'capture' | 'exit' | 'wake' | 'chat' | 'none'
export type Language = 'en' | 'hi' | 'te' | 'unknown'

export interface ClassificationResult {
  intent: Intent
  confidence: number      // 0.0 – 1.0
  language: Language
  matchedKeyword: string | null
  processingMs: number
}

// ─── Keyword Maps ─────────────────────────────────────────────────────────────

/**
 * Each entry: [keyword, weight]
 * Higher weight = higher confidence when matched.
 * Weights: exact command = 1.0, strong indicator = 0.85, weak indicator = 0.6
 */
type KeywordEntry = [string, number]

const INTENT_MAP: Record<Language, Record<Intent, KeywordEntry[]>> = {
  en: {
    capture: [
      ['capture', 1.0], ['photo', 1.0], ['take photo', 1.0], ['picture', 0.95],
      ['snap', 0.9], ['shoot', 0.85], ['record', 0.85], ['screenshot', 0.9],
      ['photograph', 0.9], ['pic', 0.8], ['hd upload', 0.9],
    ],
    exit: [
      ['exit', 1.0], ['quit', 1.0], ['stop', 0.9], ['close', 0.9],
      ['bye', 0.85], ['goodbye', 0.9], ['shut down', 0.95], ['turn off', 0.9],
      ['disconnect', 0.9], ['end', 0.8],
    ],
    wake: [
      ['hey glasses', 1.0], ['wake up', 1.0], ['hello glasses', 0.95],
      ['hey glasslink', 1.0], ['activate', 0.9], ['start', 0.75],
      ['listen', 0.8], ['attention', 0.85], ['ok glasses', 1.0],
    ],
    chat: [
      ['what is', 0.85], ['tell me', 0.9], ['describe', 0.9], ['explain', 0.85],
      ['how', 0.7], ['why', 0.7], ['who is', 0.85], ['where is', 0.85],
      ['help me', 0.8], ['can you', 0.75], ['i need', 0.7], ['what are', 0.8],
      ['search', 0.85], ['find', 0.8], ['look up', 0.9], ['navigate', 0.85],
    ],
    none: [],
  },
  hi: {
    // Hindi keywords (Devanagari)
    capture: [
      ['फोटो', 1.0], ['तस्वीर', 1.0], ['फ़ोटो लो', 1.0], ['कैप्चर', 1.0],
      ['खींचो', 0.9], ['रिकॉर्ड', 0.85], ['वीडियो', 0.85],
    ],
    exit: [
      ['बंद करो', 1.0], ['बंद', 0.9], ['रुको', 0.85], ['बाहर', 0.9],
      ['छोड़ो', 0.9], ['अलविदा', 0.9], ['बंद कर दो', 1.0],
    ],
    wake: [
      ['हैलो', 0.9], ['सुनो', 1.0], ['ध्यान दो', 1.0], ['जागो', 1.0],
      ['शुरू करो', 0.9], ['सक्रिय', 0.85], ['नमस्ते', 0.8],
    ],
    chat: [
      ['क्या है', 0.85], ['बताओ', 0.9], ['समझाओ', 0.9], ['कैसे', 0.8],
      ['कौन है', 0.85], ['कहाँ है', 0.85], ['मदद', 0.8], ['खोजो', 0.85],
      ['ढूंढो', 0.85], ['क्यों', 0.75], ['वर्णन', 0.85],
    ],
    none: [],
  },
  te: {
    // Telugu keywords
    capture: [
      ['ఫోటో', 1.0], ['చిత్రం', 1.0], ['తీయండి', 1.0], ['క్యాప్చర్', 1.0],
      ['రికార్డ్', 0.85], ['వీడియో', 0.85], ['ఫొటో', 1.0],
    ],
    exit: [
      ['మూయండి', 1.0], ['ఆపండి', 1.0], ['నిలిపివేయండి', 0.9], ['వెళ్ళు', 0.85],
      ['సెలవు', 0.9], ['మూసివేయి', 1.0], ['ఆపు', 0.9],
    ],
    wake: [
      ['హలో', 0.9], ['వినండి', 1.0], ['మేల్కొలపండి', 1.0], ['సక్రియం', 0.9],
      ['ప్రారంభించు', 0.85], ['నమస్కారం', 0.8], ['అటెన్షన్', 0.9],
    ],
    chat: [
      ['ఏమిటి', 0.85], ['చెప్పండి', 0.9], ['వివరించండి', 0.9], ['ఎలా', 0.8],
      ['ఎవరు', 0.85], ['ఎక్కడ', 0.85], ['సహాయం', 0.8], ['వెతకండి', 0.85],
      ['ఎందుకు', 0.75], ['అర్థం', 0.8],
    ],
    none: [],
  },
  unknown: {
    capture: [], exit: [], wake: [], chat: [], none: [],
  },
}

// ─── Language Detection ───────────────────────────────────────────────────────

/**
 * Detects language via Unicode codepoint range analysis.
 * Devanagari: U+0900–U+097F (Hindi)
 * Telugu:     U+0C00–U+0C7F
 * Falls back to 'en' for Latin scripts.
 */
export function detectLanguage(text: string): Language {
  let devanagari = 0, telugu = 0, latin = 0

  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    if (cp >= 0x0900 && cp <= 0x097F) devanagari++
    else if (cp >= 0x0C00 && cp <= 0x0C7F) telugu++
    else if ((cp >= 0x0041 && cp <= 0x005A) || (cp >= 0x0061 && cp <= 0x007A)) latin++
  }

  const total = devanagari + telugu + latin
  if (total === 0) return 'unknown'

  if (devanagari / total > 0.3) return 'hi'
  if (telugu / total > 0.3) return 'te'
  return 'en'
}

// ─── English Stemmer (simple suffix stripping) ────────────────────────────────

function stemEnglish(word: string): string {
  return word
    .replace(/ing$/, '')
    .replace(/ed$/, '')
    .replace(/s$/, '')
    .replace(/er$/, '')
    .replace(/ly$/, '')
}

// ─── Classifier ───────────────────────────────────────────────────────────────

export function classifyIntent(input: string): ClassificationResult {
  const t0 = performance.now()
  const normalized = input.trim().toLowerCase()

  if (!normalized) {
    return { intent: 'none', confidence: 1.0, language: 'unknown', matchedKeyword: null, processingMs: 0 }
  }

  const language = detectLanguage(normalized)
  const langMap = INTENT_MAP[language] ?? INTENT_MAP.en

  let bestIntent: Intent = 'none'
  let bestScore = 0
  let bestKeyword: string | null = null

  const intents: Intent[] = ['capture', 'exit', 'wake', 'chat']

  for (const intent of intents) {
    const keywords = langMap[intent]
    for (const [keyword, weight] of keywords) {
      // Exact substring match
      if (normalized.includes(keyword)) {
        // Longer keyword match = more specific = bonus
        const specificityBonus = Math.min(keyword.length / 20, 0.1)
        const score = weight + specificityBonus
        if (score > bestScore) {
          bestScore = score
          bestIntent = intent
          bestKeyword = keyword
        }
      }

      // English fuzzy: try stemmed version of each word in input
      if (language === 'en') {
        const words = normalized.split(/\s+/)
        for (const word of words) {
          const stemmed = stemEnglish(word)
          if (keyword === stemmed || keyword.startsWith(stemmed)) {
            const score = weight * 0.8 // reduced confidence for fuzzy match
            if (score > bestScore) {
              bestScore = score
              bestIntent = intent
              bestKeyword = `~${keyword}` // tilde prefix = fuzzy match
            }
          }
        }
      }
    }
  }

  const confidence = Math.min(bestScore, 1.0)
  const processingMs = performance.now() - t0

  return {
    intent: bestIntent,
    confidence,
    language,
    matchedKeyword: bestKeyword,
    processingMs,
  }
}

// ─── CLI demo (run with ts-node) ──────────────────────────────────────────────

if (typeof process !== 'undefined' && process.argv[1]?.includes('classifier')) {
  const testInputs = [
    // English
    { input: 'take a photo please', expected: 'capture' },
    { input: 'hey glasses wake up', expected: 'wake' },
    { input: 'what is the Eiffel Tower?', expected: 'chat' },
    { input: 'exit the app', expected: 'exit' },
    { input: 'ok glasses', expected: 'wake' },
    { input: 'zzz random noise', expected: 'none' },
    // Hindi
    { input: 'फोटो लो', expected: 'capture' },
    { input: 'बंद करो', expected: 'exit' },
    { input: 'क्या है यह?', expected: 'chat' },
    { input: 'सुनो', expected: 'wake' },
    // Telugu
    { input: 'ఫోటో తీయండి', expected: 'capture' },
    { input: 'మూయండి', expected: 'exit' },
    { input: 'చెప్పండి ఏమిటి', expected: 'chat' },
  ]

  console.log('\n🎙  GlassLink Voice Intent Classifier — Demo\n')
  console.log('─'.repeat(72))

  let correct = 0
  for (const { input, expected } of testInputs) {
    const result = classifyIntent(input)
    const ok = result.intent === expected
    if (ok) correct++
    const mark = ok ? '✅' : '❌'
    console.log(`${mark}  "${input}"`)
    console.log(`    Intent: ${result.intent.padEnd(8)} | Conf: ${(result.confidence * 100).toFixed(0).padStart(3)}% | Lang: ${result.language} | Matched: ${result.matchedKeyword ?? '—'} | ${result.processingMs.toFixed(3)}ms\n`)
  }

  console.log('─'.repeat(72))
  console.log(`Accuracy: ${correct}/${testInputs.length} (${((correct/testInputs.length)*100).toFixed(0)}%)`)
}
