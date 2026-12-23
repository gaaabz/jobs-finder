import 'server-only';
import { extractText, getDocumentProxy } from 'unpdf';

/** Plain text of every page, whitespace collapsed. Throws on a file pdf.js cannot open. */
export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(bytes);
  try {
    const { text } = await extractText(pdf, { mergePages: true });
    return text
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .trim();
  } finally {
    await pdf.loadingTask.destroy();
  }
}
