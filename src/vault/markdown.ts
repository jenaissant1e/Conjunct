import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { countTasks, parseLink, splitFrontmatter } from './notes'

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
let boxes = 0, live = true, exists: (target: string) => boolean = () => false, title = '', first = true
const md = new Marked({
  gfm: true, breaks: true,
  extensions: [
    {
      name: 'wikilink', level: 'inline', start: s => s.match(/!?\[\[/)?.index,
      tokenizer(src) { const m = /^!?\[\[([^\[\]\n]+)\]\]/.exec(src); return m ? { type: 'wikilink', raw: m[0], inner: m[1] } : undefined },
      renderer(t) {
        const l = parseLink(t.inner as string), known = exists(l.target)
        return `<a href="#" class="vt-link${known ? '' : ' is-missing'}" data-note="${esc(l.target)}"${l.heading ? ` data-heading="${esc(l.heading)}"` : ''}${known ? '' : ' title="Not written yet. Click to create it."'}>${esc(l.alias ?? (l.heading ? `${l.target} › ${l.heading}` : l.target))}</a>`
      },
    },
    {
      name: 'hashtag', level: 'inline', start: s => s.match(/(?:^|\s)#[\p{L}]/u)?.index,
      tokenizer(src) { const m = /^(\s?)#(\p{L}[\p{L}\p{N}_/-]*)/u.exec(src); return m ? { type: 'hashtag', raw: m[0], lead: m[1], tag: m[2] } : undefined },
      renderer: t => `${t.lead}<a href="#" class="vt-tag" data-tag="${esc(t.tag as string)}">#${esc(t.tag as string)}</a>`,
    },
  ],
  renderer: {
    checkbox: ({ checked }) => `<input type="checkbox" class="vt-check" data-task="${boxes++}"${checked ? ' checked' : ''}${live ? '' : ' disabled'} aria-label="Task"> `,
    heading({ tokens, depth, text }) { const again = first && depth === 1 && text.trim().toLowerCase() === title; first = false; return `<h${depth} class="vt-h${again ? ' is-title' : ''}">${this.parser.parseInline(tokens)}</h${depth}>` },
  },
})
/** Note Markdown to safe HTML. `has` tells which [[links]] already exist. */
export function renderNote(text: string, has: (target: string) => boolean, interactive = true, name = ''): string {
  const { body } = splitFrontmatter(text)
  exists = has; boxes = 0; live = interactive; title = name.trim().toLowerCase(); first = true
  let html = md.parse(body) as string
  // If Markdown saw other checkboxes than our own scan, a click could flip the wrong line: show them read-only.
  if (interactive && boxes !== countTasks(text)) { boxes = 0; live = false; first = true; html = md.parse(body) as string }
  return DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'iframe'], FORBID_ATTR: ['style'], ADD_ATTR: ['data-note', 'data-tag', 'data-task', 'data-heading'] })
}
