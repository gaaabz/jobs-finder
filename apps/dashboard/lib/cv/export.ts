import 'server-only';
import { type Block, KINDS, type Run } from './types';

export const CV_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function renderRun({ text, bold, italic }: Run) {
  let content = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
  if (italic) content = `<em>${content}</em>`;
  return bold ? `<strong>${content}</strong>` : content;
}

export function renderCv(blocks: Block[]) {
  let list = '';
  const body: string[] = [];
  for (const { kind, runs, ordered } of blocks) {
    if (!KINDS.includes(kind)) throw new Error('Invalid CV block');
    const next = kind === 'li' ? (ordered ? 'ol' : 'ul') : '';
    if (next !== list) {
      if (list) body.push(`</${list}>`);
      if (next) body.push(`<${next}>`);
      list = next;
    }
    body.push(`<${kind}>${runs.map(renderRun).join('')}</${kind}>`);
  }
  if (list) body.push(`</${list}>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CV_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CV</title><style>
@page { size: Letter; margin: 0.5in 0.75in }
body { margin: 0; font: 11pt/1.4 Arial, sans-serif; color: #192738; overflow-wrap: anywhere }
@media screen { body { max-width: 7in; margin: auto; padding: 4vw } }
h1,h2,h3,h4,h5,h6,p,li { white-space: pre-wrap; margin: 0 0 0.4em }
h1,h2,h3,h4,h5,h6 { break-after: avoid; line-height: 1.2; color: #153b52 }
h2 { font-size: 14pt; border-bottom: 1pt solid #b2c8d4; margin-top: 1em }
ol,ul { padding-left: 1.4em; margin: 0 0 0.6em }
li { break-inside: avoid }
</style></head><body>${body.join('')}</body></html>`;
}
