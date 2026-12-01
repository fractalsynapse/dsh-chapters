import fs from 'node:fs';
import path from 'node:path';
const dir = '/tmp/reanchor/.dsh/chapters';
const items = fs.readdirSync(dir).filter(f => /^\d{3}-chapter\.md$/.test(f)).sort();
const chunks = [];
for (const f of items) {
  const n = parseInt(f.slice(0, 3), 10);
  const idx = Math.floor(n / 5);
  (chunks[idx] ??= []).push(`### ${f}\n\n${fs.readFileSync(path.join(dir, f), 'utf8').trim()}`);
}
let out = '# Chapter Archive (consolidated)\n\n';
chunks.forEach((c, i) => {
  const lo = i * 5, hi = Math.min(lo + 4, items.length - 1);
  out += `## Chapters ${String(lo).padStart(3, '0')}–${String(hi).padStart(3, '0')} — bulk tool-result fragments, seq ${lo * 2}–${hi * 2 + 1}\n\n` + c.join('\n\n') + '\n\n';
});
const dest = '/tmp/reanchor/.dsh/chapters/015-earlier-history.md';
fs.writeFileSync(dest, out);
console.log('wrote', dest, 'bytes', out.length);
