import { expect, test } from 'bun:test'
import { previewIn } from './preview'

test('the page an AI names', () => {
  const b = (t: string) => '```vision-preview\n' + t + '\n```'
  expect(previewIn(`Done.\n\n${b('index.html')}`)).toBe('index.html')
  expect(previewIn(`${b('a.html')}\ntext\n${b(' http://localhost:5173 ')}\nbye`)).toBe('http://localhost:5173')
  expect(previewIn('~~~vision-preview\nsite/my page.html\n~~~')).toBe('site/my page.html')
  for (const no of ['Say vision-preview', '```html\n<p>\n```', b(''), '```vision-preview\nindex.html', b('x'.repeat(2000))]) expect(previewIn(no)).toBeNull()
})
