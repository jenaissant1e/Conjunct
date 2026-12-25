import type { Brand } from './types'
/** Accent per company: drives --accent while that company's model is selected. */
export const BRAND: Record<Brand, { accent: string; label: string }> = {
  openai: { accent: '#d9dcdc', label: 'OpenAI' }, claude: { accent: '#d97757', label: 'Anthropic' }, gemini: { accent: '#5b8dff', label: 'Google' },
  grok: { accent: '#c9ced6', label: 'xAI' }, deepseek: { accent: '#5f7dff', label: 'DeepSeek' }, kimi: { accent: '#3d95ff', label: 'Moonshot AI' },
  qwen: { accent: '#6d7dff', label: 'Alibaba' }, zai: { accent: '#7fa8ff', label: 'Z.ai' }, minimax: { accent: '#f0567a', label: 'MiniMax' },
  xiaomimimo: { accent: '#ff8a3d', label: 'Xiaomi' }, meta: { accent: '#3b9bff', label: 'Meta' }, nvidia: { accent: '#8fce3a', label: 'NVIDIA' },
  stepfun: { accent: '#3fb8d8', label: 'StepFun' }, hunyuan: { accent: '#3f8cff', label: 'Tencent' }, longcat: { accent: '#4fdc82', label: 'Meituan' },
  opencode: { accent: '#cfcac4', label: 'OpenCode' }, antigravity: { accent: '#5b8dff', label: 'Google Antigravity' },
  codex: { accent: '#d9dcdc', label: 'OpenAI' }, api: { accent: '#cfcac4', label: 'Your API' },
}
export const logo = (b: Brand) => `/logos/${b === 'codex' ? 'openai' : b}.svg`
