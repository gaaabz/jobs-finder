import { type DefaultTreeAdapterMap, parse } from 'parse5';
import { extractPdfText } from '@/lib/profile/pdf';
import { wordBlocks } from './docx';
import { type Block, CvError, FORMATS, KINDS, MAX_CV_BYTES, type Version } from './types';

const OMIT = new Set([
  'head',
  'style',
  'script',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'canvas',
  'audio',
  'video',
  'textarea',
  'select',
  'button',
]);
const GROUP = new Set([
  'section',
  'div',
  'header',
  'footer',
  'article',
  'tr',
  'td',
  'ul',
  'ol',
  'br',
]);

interface Context extends Omit<Block, 'runs'> {
  bold?: boolean;
  italic?: boolean;
}

function htmlBlocks(bytes: Buffer): Block[] {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!/<[a-z][\w-]*(?:\s|>)/i.test(source) || source.includes('\0')) {
    throw new CvError('Choose a UTF-8 HTML document.');
  }
  if ((source.match(/</g)?.length ?? 0) > 20000) throw new CvError('The HTML is too complex.');
  const blocks: Block[] = [];
  let current: Block | undefined;
  function visit(node: DefaultTreeAdapterMap['node'], context: Context, depth: number) {
    if (depth > 80) throw new CvError('The HTML is too deeply nested.');
    if ('value' in node) {
      const { kind, ordered, bold, italic } = context;
      if (!current) {
        current = { kind, runs: [], ordered };
        blocks.push(current);
      }
      current.runs.push({ text: node.value.replace(/\s+/g, ' '), bold, italic });
      return;
    }
    if (!('childNodes' in node)) return;
    let boundary = false;
    if ('tagName' in node) {
      const tag = node.tagName;
      if (OMIT.has(tag) || node.attrs.some((a) => a.name === 'hidden')) return;
      const kind = KINDS.find((value) => tag === value);
      boundary = Boolean(kind || GROUP.has(tag));
      if (boundary) current = undefined;
      context = { ...context };
      if (kind && !(tag === 'p' && context.kind === 'li')) context.kind = kind;
      if (tag === 'ol' || tag === 'ul') context.ordered = tag === 'ol';
      if (tag === 'b' || tag === 'strong') context.bold = true;
      if (tag === 'em' || tag === 'i') context.italic = true;
    }
    for (const child of node.childNodes) visit(child, context, depth + 1);
    if (boundary) current = undefined;
  }
  visit(parse(source), { kind: 'p' }, 0);
  return blocks;
}

export async function extract(file: File, bytes: Buffer) {
  const name = file.name.split(/[\\/]/).at(-1)?.trim() ?? '';
  const format = FORMATS.find((ext) => name.toLowerCase().endsWith(`.${ext}`));
  if (!format || name.length > 255) throw new CvError('Choose a PDF, DOCX or HTML file.');
  if (!bytes.length || bytes.length > MAX_CV_BYTES) throw new CvError('Choose a file up to 5 MiB.');
  let raw: Block[];
  try {
    if (format === 'pdf') {
      if (bytes.toString('ascii', 0, 5) !== '%PDF-') throw new CvError('Invalid PDF header.');
      const text = await extractPdfText(new Uint8Array(bytes));
      raw = text.split('\n').map((text) => ({ kind: 'p', runs: [{ text }] }));
    } else {
      raw = format === 'docx' ? wordBlocks(bytes) : htmlBlocks(bytes);
    }
  } catch (error) {
    if (error instanceof CvError) throw error;
    throw new CvError(`Cannot read this ${format.toUpperCase()}. Check the format and encryption.`);
  }
  const blocks = raw.filter((block) => block.runs.some((run) => run.text.trim()));
  const text = plainText(blocks);
  if (!text) throw new CvError('No readable text. Scanned documents need OCR first.');
  if (text.length > 100000 || blocks.length > 3000 || JSON.stringify(blocks).length > 500000) {
    throw new CvError('Too much text or formatting. Choose a shorter CV.');
  }
  return { name, format, blocks, text } satisfies Omit<Version, 'id' | 'createdAt'>;
}

export function plainText(blocks: Block[]) {
  return blocks
    .map((block) =>
      block.runs
        .map((run) => run.text)
        .join('')
        .trim(),
    )
    .join('\n');
}
