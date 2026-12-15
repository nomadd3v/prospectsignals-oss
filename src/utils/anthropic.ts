/**
 * Minimal Claude Haiku client for chain/category classification (ADR-003).
 *
 * Single-shot messages.create (NOT messages.batches.create → not batch-governor
 * gated). Direct fetch, no SDK dependency. Env-gated on ANTHROPIC_API_KEY.
 */

import 'dotenv/config'

const MODEL = 'claude-haiku-4-5-20251001'
const ENDPOINT = 'https://api.anthropic.com/v1/messages'

export interface NameInput {
  name: string
  city?: string | null
  type?: string | null
  market_count?: number
}

export interface ChainResult {
  name: string
  chain_scale: string // independent | small_local | regional | national_corporate
  brand: string | null
  category: string // restaurant|bar|cafe|... | hotel|gas_station|grocery|retail|other
}

/** True when ANTHROPIC_API_KEY is set. */
export function anthropicConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY)
}

function buildPrompt(names: NameInput[]): string {
  const list = names
    .map((n, i) => `${i + 1}. name="${n.name}" | city="${n.city ?? ''}" | type="${n.type ?? ''}" | market_count=${n.market_count ?? 1}`)
    .join('\n')
  return `You classify US restaurant-industry businesses for a POS sales team in a local market.

For EACH business, output two fields:

1) chain_scale — exactly one of:
   - "independent" : single location, locally owned
   - "small_local" : ~2-5 locations, local/family owner
   - "regional" : ~5-50 locations, regional brand
   - "national_corporate" : national brand / large franchise (McDonald's, Subway, Wendy's, Domino's, Bojangles, Waffle House, Hardee's, Pizza Hut, Papa John's, Tropical Smoothie, Hunt Brothers, Marco's Pizza, Dunkin', etc.)
   HINT: market_count = how many times this exact name appears in our local market. A high count suggests a chain — BUT generic names (e.g. "Hong Kong Chinese Restaurant", "China King", "El Mexicano", "New China") are usually DIFFERENT independent owners sharing a generic name; classify those "independent" unless it's a known national brand.

2) category — exactly one of:
   food-service (a POS prospect): "restaurant","bar","cafe","bakery","brewery","caterer","food_truck","ice_cream","deli","food_market"
   NOT a prospect (bad scrape match): "hotel","gas_station","grocery","retail","other"
   Use the type hint. Hotels, gas stations/convenience stores, grocery stores, liquor stores, malls, and pure retailers are NOT restaurant prospects.
   brand = the chain brand name if it's a recognizable chain, else null.

Return ONLY a JSON array — one object per business, SAME ORDER, no prose:
[{"name":"<echo the name>","chain_scale":"...","brand":<string|null>,"category":"..."}]

Businesses:
${list}`
}

/** Extract the first JSON array from a model response, defensively. */
function parseJsonArray(text: string): ChainResult[] {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end === -1 || end < start) throw new Error(`no JSON array in response: ${text.slice(0, 200)}`)
  const arr = JSON.parse(text.slice(start, end + 1)) as ChainResult[]
  return arr
}

/** Classify a chunk of names (≤ ~100). Throws on HTTP / parse error. */
export async function classifyChunk(names: NameInput[]): Promise<ChainResult[]> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) throw new Error('ANTHROPIC_API_KEY not set')
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 8192,
      messages: [{ role: 'user', content: buildPrompt(names) }],
    }),
  })
  if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const data = (await res.json()) as { content?: { text?: string }[] }
  const text = data.content?.[0]?.text ?? ''
  return parseJsonArray(text)
}
