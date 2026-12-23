import { crc32, inflateRawSync } from 'node:zlib';
import { DOMParser, type Element } from '@xmldom/xmldom';
import { type Block, CvError } from './types';

const PART = 'word/document.xml';
const MAX_XML = 2 * 1024 * 1024;
const WORD = [
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
];

function invalid(): never {
  throw new CvError('Invalid or unsupported DOCX. Save an unencrypted copy in Word and retry.');
}

function documentXml(zip: Buffer): string {
  const end = zip.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (end < 0 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) invalid();
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count > 1024 || offset + zip.readUInt32LE(end + 12) !== end) invalid();
  let xml: Buffer | undefined;
  for (let i = 0; i < count; i++) {
    const entry = offset;
    if (zip.readUInt32LE(entry) !== 0x02014b50) invalid();
    const nameEnd = entry + 46 + zip.readUInt16LE(entry + 28);
    offset = nameEnd + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
    if (offset > end) invalid();
    if (zip.toString('utf8', entry + 46, nameEnd) !== PART) continue;
    const local = zip.readUInt32LE(entry + 42);
    const method = zip.readUInt16LE(entry + 10);
    const size = zip.readUInt32LE(entry + 24);
    if (size > MAX_XML) throw new CvError('The Word document body exceeds 2 MiB.');
    if (
      xml ||
      zip.readUInt32LE(local) !== 0x04034b50 ||
      zip.readUInt16LE(entry + 8) & 1 ||
      zip.readUInt16LE(local + 6) & 1 ||
      zip.readUInt16LE(local + 8) !== method ||
      (method !== 0 && method !== 8) ||
      zip.readUInt16LE(local + 26) !== PART.length ||
      zip.toString('utf8', local + 30, local + 30 + PART.length) !== PART
    )
      invalid();
    const start = local + 30 + PART.length + zip.readUInt16LE(local + 28);
    const stop = start + zip.readUInt32LE(entry + 20);
    if (stop > entry) invalid();
    const data = zip.subarray(start, stop);
    xml = method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_XML });
    if (xml.length !== size || crc32(xml) !== zip.readUInt32LE(entry + 16)) invalid();
  }
  if (!xml || offset !== end) invalid();
  return new TextDecoder('utf-8', { fatal: true }).decode(xml);
}

export function wordBlocks(zip: Buffer): Block[] {
  const source = documentXml(zip);
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(source) || source.includes('\0')) invalid();
  const root = new DOMParser({ onError: invalid }).parseFromString(
    source,
    'application/xml',
  ).documentElement;
  const ns = root?.namespaceURI;
  if (!root || !ns || !WORD.includes(ns) || root.localName !== 'document') invalid();
  const body = root.getElementsByTagNameNS(ns, 'body').item(0);
  if (!body || body.parentNode !== root) invalid();
  const blocks: Block[] = [];
  function visit(node: Element, depth: number, block?: Block) {
    if (depth > 80) invalid();
    if (node.namespaceURI !== ns || node.localName === 'del') return;
    if (node.localName === 'p') {
      block = { kind: 'p', runs: [] };
      blocks.push(block);
    }
    if (block && node.localName === 't') block.runs.push({ text: node.textContent ?? '' });
    if (block && ['br', 'tab', 'cr'].includes(node.localName ?? '')) block.runs.push({ text: ' ' });
    for (const child of node.childNodes) {
      if (child.nodeType === 1) visit(child as Element, depth + 1, block);
    }
  }
  visit(body, 0);
  return blocks;
}
