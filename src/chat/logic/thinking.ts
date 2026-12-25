import type { Brand } from '../../lib/types'

/** What each AI "does" while it thinks. Short, present tense, never a claim about what it is really doing. */
export const WORDS: Record<Brand, readonly string[]> = {
  claude: ['Musing', 'Percolating', 'Noodling', 'Simmering', 'Mulling it over', 'Weaving it together'],
  gemini: ['Pondering', 'Stargazing', 'Connecting the dots', 'Aligning the stars', 'Exploring angles'],
  antigravity: ['Floating an idea', 'Defying gravity', 'Drifting through ideas', 'Finding lift'],
  openai: ['Reasoning', 'Turning it over', 'Untying the knot', 'Piecing it together', 'Considering'],
  grok: ['Grokking', 'Peering into the void', 'Bending spacetime', 'Circling the event horizon'],
  deepseek: ['Diving deeper', 'Sounding the depths', 'Following the current', 'Coming up for air'],
  kimi: ['Moongazing', 'Waxing thoughtful', 'Orbiting the question', 'Waiting for moonrise'],
  qwen: ['Unfolding the question', 'Folding ideas', 'Untangling', 'Turning the kaleidoscope'],
  zai: ['Zeroing in', 'Zigzagging through ideas', 'Sketching a path', 'Joining the lines'],
  minimax: ['Finding the rhythm', 'Tuning in', 'Turning it up', 'Composing'],
  xiaomimimo: ['Looking around', 'Peeking at the answer', 'Blinking thoughtfully', 'Keeping an eye on it'],
  meta: ['Looping it through', 'Going round again', 'Thinking in circles', 'Following the ribbon'],
  nvidia: ['Warming up the cores', 'Crunching', 'Lighting up the grid', 'Running in parallel'],
  stepfun: ['One step at a time', 'Climbing', 'Taking the stairs', 'Nearly at the landing'],
  hunyuan: ['Stirring the cosmos', 'Swirling', 'Finding order in chaos', 'Gathering clouds'],
  longcat: ['Stretching', 'Having a long think', 'Stalking the answer', 'Getting longer'],
  codex: ['Reading the brief', 'Sketching it out', 'Checking the details', 'Tying up loose ends'],
  api: ['Asking your API', 'Lining up an answer', 'Turning the key', 'Checking the workings'],
  opencode: ['Parsing', 'Compiling thoughts', 'Following the stack', 'Reading between the brackets'],
}
export const WORD_MS = 4200

/** The word to show now. Starts at a different one for each reply, then goes through the list in order. */
export function wordAt(brand: Brand | undefined, seed: string, ms: number): string {
  const l = brand && WORDS[brand]
  if (!l) return 'Thinking'
  let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return l[(h + Math.floor(Math.max(0, ms) / WORD_MS)) % l.length]
}
