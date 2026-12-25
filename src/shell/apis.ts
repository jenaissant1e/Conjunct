import type { ApiKind, Brand } from '../lib/types'

export interface Preset { name: string; text: string; brand: Brand; kind: ApiKind; url: string; keys?: string }
export const PRESETS: Preset[] = [
  { name: 'Any API', text: 'Type the address yourself', brand: 'api', kind: 'openai', url: '' },
  { name: 'OpenAI', text: 'GPT models', brand: 'openai', kind: 'responses', url: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys' },
  { name: 'Anthropic', text: 'Claude models', brand: 'claude', kind: 'anthropic', url: 'https://api.anthropic.com/v1', keys: 'https://platform.claude.com/settings/keys' },
  { name: 'Google AI Studio', text: 'Gemini models', brand: 'gemini', kind: 'google', url: 'https://generativelanguage.googleapis.com/v1beta', keys: 'https://aistudio.google.com/apikey' },
  { name: 'OpenRouter', text: 'Hundreds of models, one key', brand: 'api', kind: 'openai', url: 'https://openrouter.ai/api/v1', keys: 'https://openrouter.ai/settings/keys' },
  { name: 'Venice AI', text: 'Private and open models, one key', brand: 'api', kind: 'openai', url: 'https://api.venice.ai/api/v1', keys: 'https://venice.ai/settings/api' },
  { name: 'Groq', text: 'Very fast open models', brand: 'api', kind: 'openai', url: 'https://api.groq.com/openai/v1', keys: 'https://console.groq.com/keys' },
  { name: 'DeepSeek', text: 'DeepSeek models', brand: 'deepseek', kind: 'openai', url: 'https://api.deepseek.com/v1', keys: 'https://platform.deepseek.com/api_keys' },
  { name: 'xAI', text: 'Grok models', brand: 'grok', kind: 'openai', url: 'https://api.x.ai/v1', keys: 'https://console.x.ai' },
  { name: 'Mistral', text: 'Mistral models', brand: 'api', kind: 'openai', url: 'https://api.mistral.ai/v1', keys: 'https://console.mistral.ai/api-keys' },
  { name: 'NVIDIA', text: 'Models hosted by NVIDIA', brand: 'nvidia', kind: 'openai', url: 'https://integrate.api.nvidia.com/v1', keys: 'https://build.nvidia.com' },
  { name: 'Ollama', text: 'Models on this PC, no key', brand: 'api', kind: 'openai', url: 'http://localhost:11434/v1' },
  { name: 'LM Studio', text: 'Models on this PC, no key', brand: 'api', kind: 'openai', url: 'http://localhost:1234/v1' },
]
export const KINDS: { value: ApiKind; label: string; hint?: string }[] = [
  { value: 'openai', label: 'OpenAI compatible (most services)' },
  { value: 'responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic compatible' },
  { value: 'google', label: 'Google Gemini' },
]
export const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i.test(url.trim())
const WORDS: [RegExp, Brand][] = [[/claude/, 'claude'], [/gemini|gemma/, 'gemini'], [/deepseek/, 'deepseek'], [/grok/, 'grok'], [/kimi|moonshot/, 'kimi'], [/qwen|qwq/, 'qwen'], [/\bglm|\bz-?ai\b/, 'zai'], [/minimax/, 'minimax'], [/llama/, 'meta'], [/nemotron/, 'nvidia'], [/\bgpt|\bo[134]\b|codex/, 'openai']]
/** The logo of whoever made a model, from its id. Without the reseller's prefix, so "groq/llama" is Meta's. */
export const brandOf = (id: string): Brand => { const t = (id.split('/').pop() ?? id).toLowerCase(); return WORDS.find(([r]) => r.test(t))?.[1] ?? 'api' }
