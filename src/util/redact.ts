const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g
const PEM_TRUNC_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[^\n]{0,256}(?:\n[A-Za-z0-9+/= \t]{16,128}){0,80}/g
const SK_KEY_RE = /(?<![A-Za-z0-9_-])(?:sk-ant-[A-Za-z0-9_-]{16,256}|sk-proj-[A-Za-z0-9_-]{16,256}|sk[-_][A-Za-z0-9_-]{20,256})/gi
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,256}|github_pat_[A-Za-z0-9_]{20,256})\b/g
const AWS_KEY_RE = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{35}\b/g
const SLACK_TOKEN_RE = /\bxox[baprs]-[A-Za-z0-9-]{10,256}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,512}\.eyJ[A-Za-z0-9_-]{10,1024}\.[A-Za-z0-9_-]{10,512}\b/g
const BEARER_RE = /\b(Bearer)\s{1,8}[A-Za-z0-9._~+/=-]{20,2048}/gi
const BASIC_RE = /\b(Basic)\s{1,8}[A-Za-z0-9+/=]{16,2048}/gi
const CRED_URL_RE = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]{0,19}:\/\/)[^\s:@\/]{1,128}:[^\s@\/]{3,256}@([^\s\/]{1,256})/gi
const ASSIGN_RE =
  /((?<![A-Za-z0-9_])[A-Za-z0-9_]{0,40}(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|access[_-]?key|private[_-]?key)(?:_[A-Za-z0-9_]{1,40})?['"]?\s{0,8}[=:]\s{0,8}['"]?)(?!process\.env\.|\$|\[REDACTED)[A-Za-z0-9+/._=-]{12,512}(['"]?)/gi

export let redactSecrets = function redactSecrets(text: string): string {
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

const jsRedactSecrets = redactSecrets

// >>> fast-anything: src.util.redact.redactSecrets >>>
// Uses the verified Rust port. FAST_ANYTHING_DISABLE=1 runs the JavaScript above instead.
// Undo with:  fast-anything disable src.util.redact.redactSecrets
if (!process.env.FAST_ANYTHING_DISABLE) {
  try {
    redactSecrets = process.getBuiltinModule("node:module").createRequire(import.meta.url)("../../.fast/lib/fa_src_util_redact_redactsecrets.node").redactSecrets;
  } catch {}
}
// <<< fast-anything: src.util.redact.redactSecrets <<<

if (!process.env.FAST_ANYTHING_DISABLE && import.meta.url.startsWith('file:///$bunfs/') && redactSecrets === jsRedactSecrets) {
  try {
    const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const path = process.getBuiltinModule('node:path') as typeof import('node:path')
    const mod = process.getBuiltinModule('node:module') as typeof import('node:module')
    const exe = fs.realpathSync(process.execPath)
    redactSecrets = mod.createRequire(exe)(path.join(path.dirname(exe), '../.fast/lib/fa_src_util_redact_redactsecrets.node')).redactSecrets
  } catch {}
}
