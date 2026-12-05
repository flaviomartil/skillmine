const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
const PEM_TRUNC_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?(?=\n\n|$))/g
const SK_KEY_RE = /(?<![A-Za-z0-9_-])(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-proj-[A-Za-z0-9_-]{16,}|sk[-_][A-Za-z0-9_-]{20,})/gi
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
const AWS_KEY_RE = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{35}\b/g
const SLACK_TOKEN_RE = /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{20,}/gi
const BASIC_RE = /\b(Basic)\s+[A-Za-z0-9+/=]{16,}/gi
const CRED_URL_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s:@\/]+:[^\s@\/]{3,}@([^\s\/]+)/gi
const ASSIGN_RE =
  /((?<![A-Za-z0-9])(?:[A-Za-z0-9_]*?(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|access[_-]?key|private[_-]?key))(?:_[A-Za-z0-9_]+)?['"]?\s*[=:]\s*['"]?)(?!process\.env\.|\$|\[REDACTED)[A-Za-z0-9+/._=-]{12,}(['"]?)/gi

export function redactSecrets(text: string): string {
  if (!text) return text
  return text
    .replace(PEM_BLOCK_RE, '[REDACTED:private_key]')
    .replace(PEM_TRUNC_RE, '[REDACTED:private_key]')
    .replace(SK_KEY_RE, '[REDACTED:api_key]')
    .replace(GITHUB_TOKEN_RE, '[REDACTED:github_token]')
    .replace(AWS_KEY_RE, '[REDACTED:aws_key]')
    .replace(GOOGLE_KEY_RE, '[REDACTED:google_key]')
    .replace(SLACK_TOKEN_RE, '[REDACTED:slack_token]')
    .replace(JWT_RE, '[REDACTED:jwt]')
    .replace(BEARER_RE, '$1 [REDACTED:token]')
    .replace(BASIC_RE, '$1 [REDACTED:credentials]')
    .replace(CRED_URL_RE, '$1[REDACTED:credentials]@$2')
    .replace(ASSIGN_RE, '$1[REDACTED:secret]$2')
}
