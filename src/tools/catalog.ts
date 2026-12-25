import type { McpServer } from '../lib/types'

/** Connectors that answer without a sign-in window, checked on 25 December 2026. `key`: what to paste, and where to get it. */
export interface Offer { id: string; name: string; by: string; text: string; color: string; mark?: string; url?: string; run?: string[]; key?: { label: string; get: string }; node?: boolean }
export const CATALOG: Offer[] = [
  { id: 'context7', name: 'Context7', by: 'Upstash', text: 'Current documentation for thousands of code libraries', color: '#10b981', url: 'https://mcp.context7.com/mcp' },
  { id: 'github', name: 'GitHub', by: 'GitHub', text: 'Read and change issues, pull requests and files in your repositories', color: '#8b949e', mark: 'github', url: 'https://api.githubcopilot.com/mcp/', key: { label: 'Personal access token', get: 'https://github.com/settings/personal-access-tokens' } },
  { id: 'deepwiki', name: 'DeepWiki', by: 'Cognition', text: 'Ask how any public GitHub project works', color: '#4f8cff', url: 'https://mcp.deepwiki.com/mcp' },
  { id: 'exa', name: 'Exa', by: 'Exa', text: 'Web search made for AIs', color: '#5b6cff', url: 'https://mcp.exa.ai/mcp' },
  { id: 'huggingface', name: 'Hugging Face', by: 'Hugging Face', text: 'Find AI models, datasets and papers', color: '#ffb000', mark: 'huggingface', url: 'https://huggingface.co/mcp' },
  { id: 'supabase', name: 'Supabase', by: 'Supabase', text: 'Look into and change your databases and projects', color: '#3ecf8e', mark: 'supabase', url: 'https://mcp.supabase.com/mcp', key: { label: 'Access token', get: 'https://supabase.com/dashboard/account/tokens' } },
  { id: 'mslearn', name: 'Microsoft Learn', by: 'Microsoft', text: 'Official Microsoft and Azure documentation', color: '#2f8fe6', url: 'https://learn.microsoft.com/api/mcp' },
  { id: 'cloudflare', name: 'Cloudflare Docs', by: 'Cloudflare', text: 'Search the Cloudflare documentation', color: '#f6821f', mark: 'cloudflare', url: 'https://docs.mcp.cloudflare.com/mcp' },
  { id: 'stripe', name: 'Stripe', by: 'Stripe', text: 'Look up payments, customers and Stripe documentation', color: '#7a73ff', mark: 'stripe', url: 'https://mcp.stripe.com', key: { label: 'Restricted API key', get: 'https://dashboard.stripe.com/apikeys' } },
  { id: 'aws', name: 'AWS Knowledge', by: 'Amazon', text: 'AWS documentation, guides and best practice', color: '#ff9900', url: 'https://knowledge-mcp.global.api.aws' },
  { id: 'svelte', name: 'Svelte', by: 'Svelte', text: 'Svelte documentation and code checks', color: '#ff3e00', mark: 'svelte', url: 'https://mcp.svelte.dev/mcp' },
  { id: 'astro', name: 'Astro Docs', by: 'Astro', text: 'The Astro documentation, always current', color: '#c46bff', mark: 'astro', url: 'https://mcp.docs.astro.build/mcp' },
  { id: 'playwright', name: 'Playwright', by: 'Microsoft', text: 'Lets an AI click through websites in its own browser', color: '#45ba4b', run: ['npx', '-y', '@playwright/mcp@latest'], node: true },
]
const bare = (u?: string) => (u ?? '').toLowerCase().replace(/\/+$/, '')
/** The user's own server for this offer, however they named it. */
export const added = (o: Offer, l: McpServer[]) => l.find(s => (o.url ? bare(s.url) === bare(o.url) : !!s.args.length && s.args.join(' ') === o.run!.slice(1).join(' ')))
export function serverOf(o: Offer, key: string, taken: string[]): McpServer {
  let name = o.id; for (let i = 2; taken.some(t => t.toLowerCase() === name); i++) name = `${o.id}-${i}`
  const base = { id: '', name, env: {}, enabled: true, source: 'yours' as const }
  return o.url ? { ...base, transport: 'http', args: [], url: o.url, headers: key.trim() ? { Authorization: `Bearer ${key.trim().replace(/^bearer\s+/i, '')}` } : {} } : { ...base, transport: 'stdio', command: o.run![0], args: o.run!.slice(1), headers: {} }
}
export const matches = (q: string, ...t: (string | undefined)[]) => { const w = q.toLowerCase().split(/\s+/).filter(Boolean), all = t.join(' ').toLowerCase(); return w.every(x => all.includes(x)) }
