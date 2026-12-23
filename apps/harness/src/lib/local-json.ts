import type { LocalTask } from '../scoring/local-invoker';

export function composeStructuredPrompt(prompt: string, task?: LocalTask): string {
  if (!task) return prompt;
  return `${task.systemPrompt}\n\nRespond with only a JSON value matching this JSON Schema:\n${JSON.stringify(task.schema)}\n\n${prompt}`;
}

function findJsonEnd(text: string, start: number): number {
  const opening = text[start];
  if (opening !== '{' && opening !== '[') return -1;
  const stack: string[] = [opening];
  let inString = false;
  let escaped = false;
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{' || char === '[') {
      stack.push(char);
      continue;
    }
    if (char === '}' || char === ']') {
      const expected = char === '}' ? '{' : '[';
      if (stack.at(-1) !== expected) return -1;
      stack.pop();
      if (stack.length === 0) return index;
    }
  }
  return -1;
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export function extractJsonValue(text: string, label: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error(`${label} returned an empty response.`);
  const direct = tryParse(trimmed);
  if (direct.ok) return direct.value;
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const body = match[1]?.trim() ?? '';
    if (body.length === 0) continue;
    const fenced = tryParse(body);
    if (fenced.ok) return fenced.value;
  }
  for (let start = 0; start < trimmed.length; start++) {
    const char = trimmed[start];
    if (char !== '{' && char !== '[') continue;
    const end = findJsonEnd(trimmed, start);
    if (end < 0) continue;
    const embedded = tryParse(trimmed.slice(start, end + 1));
    if (embedded.ok) return embedded.value;
  }
  throw new Error(
    `${label} returned non-JSON output (unable to parse response): ${trimmed.slice(0, 500)}`,
  );
}
