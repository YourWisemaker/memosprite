/**
 * Conservative secret redaction.
 *
 * Memory stores are easy to commit to git or sync between machines, so we strip
 * a handful of high-confidence credential patterns before persisting. The goal
 * is to avoid the obvious footguns (someone pasting an API key into a memory),
 * not to be a full DLP scanner — patterns are intentionally narrow to minimise
 * false positives on ordinary prose.
 */

const PLACEHOLDER = "[REDACTED]";

const PATTERNS: RegExp[] = [
  // Private key blocks
  /-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z]+)? PRIVATE KEY-----/g,
  // OpenAI / Anthropic style keys
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  // AWS access key id
  /\bAKIA[0-9A-Z]{16}\b/g,
  // GitHub tokens
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  // Google API key
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // Slack token
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // Bearer tokens in headers
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/g,
];

export interface RedactionResult {
  text: string;
  redacted: boolean;
}

/** Replace any high-confidence secrets in `text` with a placeholder. */
export function redactSecrets(text: string): RedactionResult {
  let redacted = false;
  let result = text;
  for (const pattern of PATTERNS) {
    result = result.replace(pattern, () => {
      redacted = true;
      return PLACEHOLDER;
    });
  }
  return { text: result, redacted };
}
