export const DEFAULT_CLAUDE_MODEL = 'claude-haiku-4-5-20251001';

/**
 * The isolation flags, verified live on Claude Code 2.1.280 (2026-09-22) to keep
 * `--json-schema` working while loading no tools, user/project settings, hooks, MCP servers
 * or skills: a trivial prompt went from ~155k input tokens to 430.
 *
 * NEVER add `--bare`: it makes the CLI bill ANTHROPIC_API_KEY instead of the
 * subscription. The prompt goes on stdin, never argv: long prompts exceed
 * Windows' ~32 KB command-line limit (`spawn ENAMETOOLONG`).
 */
export function buildClaudeArgs(model: string, schema: object, systemPrompt: string): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(schema),
    '--tools',
    '',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--system-prompt',
    systemPrompt,
    '--model',
    model,
  ];
}
