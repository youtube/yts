/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/** Placeholder string inserted when redacting sensitive values. */
export const REDACTED_VALUE = '<REDACTED>';

/**
 * Canonical snake_case keys whose values are redacted across logs and reports.
 */
export const SENSITIVE_KEYS: readonly string[] = [
  'wr_code',
  'authorization',
  'access_token',
  'refresh_token',
  'client_secret',
];

const KEY_ALTERNATION = SENSITIVE_KEYS.map((key) =>
  key.replace(/_/g, '[_-]?'),
).join('|');

const SENSITIVE_KEY_LOOKUP = buildSensitiveKeyLookup(SENSITIVE_KEYS);

const SENSITIVE_PREFILTER_REGEX = new RegExp(KEY_ALTERNATION, 'i');

const BOUNDARY_PREFIX = '(^|\\u001b\\[[0-9;]*m|[^a-z0-9_-])';

const WHOLE_QUOTED_PREFIX = '(^|\\u001b\\[[0-9;]*m|[\\s(\\[,:=])';

const UNQUOTED_PROP_PREFIX = '(^|\\u001b\\[[0-9;]*m|[\\s,{(\\[;])';

// Known HTTP/RPC auth schemes whose scheme identifier is non-sensitive and can
// be preserved cleanly before `<REDACTED>`.
const TOKEN_AUTH_SCHEMES = '(?:bearer|basic|token)';
const KEY_VAL_AUTH_SCHEMES =
  '(?:oauth|oauth2|digest|negotiate|ntlm|apikey|api-key|aws4-[a-z0-9-]+|sapisid[0-9a-z]*hash)';
const KNOWN_AUTH_SCHEMES =
  '(?:' + TOKEN_AUTH_SCHEMES + '|' + KEY_VAL_AUTH_SCHEMES + ')';

// Common prose words not to swallow as an unknown scheme's credential token.
const PROSE_STOP_WORDS =
  '(?:and|or|at|in|on|to|for|from|with|by|failed|error|status)';
const STOP_WORD_BOUNDARY = '(?=[\\s,;)\\]}]|$)';
const EMPTY_PLACEHOLDER_LOOKAHEAD = '(?!(?:null|undefined)(?=[\\s,;.)\\]}]|$))';

const TOKEN_NO_SPACE = '[^\\x00-\\x1f\\x7f\\s"\'`,;\\\\)\\]}<>]+';

// Comma-separated key=value auth parameters (e.g. HTTP Digest or AWS SigV4).
// Requires non-`=` start after `=` so base64 `==` padding never matches as `k=v`,
// and permits `;`-delimited header/token lists inside parameter values (such as
// AWS SigV4 SignedHeaders=host;x-amz-date) without matching trailing `;k=v`.
const AUTH_PARAM_UNQUOTED_VALUE =
  '[^\\x00-\\x1f\\x7f\\s"\',;=\\\\)\\]}<>][^\\x00-\\x1f\\x7f\\s"\',;\\\\)\\]}<>]*' +
  '(?:;[^\\x00-\\x1f\\x7f\\s"\',;=\\\\)\\]}<>]+(?=[\\s,;)\\]}]|$))*';
const AUTH_PARAMS_PATTERN =
  '[a-z0-9_-]+=(?:"(?:[^\\r\\n"\\\\]|\\\\[^\\r\\n])*"|' +
  AUTH_PARAM_UNQUOTED_VALUE +
  ')(?:,[ \\t]*[a-z0-9_-]+=(?:"(?:[^\\r\\n"\\\\]|\\\\[^\\r\\n])*"|' +
  AUTH_PARAM_UNQUOTED_VALUE +
  '))*';

// Unescaped CLI/header and JSON/JSPB quoted string bodies. Backslash-escaped
// quotes (at arbitrary JSON escaping depths) are handled by a deterministic
// linear quote scanner when the text contains `\`.
const CLI_DQ_BODY = '(?:[^\\x00-\\x1f\\x7f"\\\\]|\\\\[^\\r\\n])+';
const CLI_SQ_BODY = '(?:[^\\x00-\\x1f\\x7f\'\\\\]|\\\\[^\\r\\n])+';
const JSON_DQ_BODY = '(?:[^"\\\\]|\\\\.)+';
const JSON_SQ_BODY = '(?:[^\'\\\\]|\\\\.)+';

// Percent-encoded characters allowed in param values, excluding encoded
// delimiters (&, #, space, ", ', comma, ;, <, >, LF, CR, ), ], }).
const PARAM_VALUE_PATTERN =
  '(?:[^\\x00-\\x1f\\x7f&#\\s"\'`,;\\\\)\\]}<>%]|' +
  '%(?!(?:25)*(?:26|23|20|22|27|2c|3b|3c|3e|0a|0d|29|5d|7d))[0-9a-f]{2})+';

const PARAM_SPACE_PATTERN = '(?:[ \\t+]|%(?:25)*20)';

const PARAM_PREFIX =
  '(^|\\u001b\\[[0-9;]*m|%(?:25)*[0-9a-f]{2}|[^a-z0-9_%-])';

const NON_AUTH_KEYS = SENSITIVE_KEYS.filter((k) => k !== 'authorization')
  .map((key) => key.replace(/_/g, '[_-]?'))
  .join('|');

// Matches query/form/flag key=value pairs (plain or percent-encoded) without
// swallowing URL delimiters, quotes, control chars/ANSI codes, or delimiters.
const SENSITIVE_PARAM_REGEXES: readonly RegExp[] = [
  new RegExp(
    PARAM_PREFIX +
      '(authorization(?:=|%(?:25)*3d)(?:' +
      KNOWN_AUTH_SCHEMES +
      ')' +
      PARAM_SPACE_PATTERN +
      '+)(' +
      PARAM_VALUE_PATTERN +
      '(?:' +
      PARAM_SPACE_PATTERN +
      '+sapisid[0-9a-z]*hash' +
      PARAM_SPACE_PATTERN +
      '+' +
      PARAM_VALUE_PATTERN +
      ')*)',
    'gi',
  ),
  new RegExp(
    PARAM_PREFIX +
      '(authorization(?:=|%(?:25)*3d)(?!(?:' +
      KNOWN_AUTH_SCHEMES +
      ')(?:' +
      PARAM_SPACE_PATTERN +
      '|$)))(' +
      '[a-z][a-z0-9._-]*(?:[ \\t]|%(?:25)*20)+(?!(?:' +
      PROSE_STOP_WORDS +
      ')(?:[\\s&#,;)\\]}]|%(?:25)*(?:20|26|23|2c|3b|29|5d|7d)|$))' +
      PARAM_VALUE_PATTERN +
      '|' +
      PARAM_VALUE_PATTERN +
      ')',
    'gi',
  ),
  new RegExp(
    PARAM_PREFIX +
      '((?:' +
      NON_AUTH_KEYS +
      ')(?:=|%(?:25)*3d))(' +
      PARAM_VALUE_PATTERN +
      ')',
    'gi',
  ),
];

const QUOTE_VARIANTS: ReadonlyArray<{
  readonly open: string;
  readonly cliBody: string;
  readonly jsonBody: string;
}> = [
  {open: '"', cliBody: CLI_DQ_BODY, jsonBody: JSON_DQ_BODY},
  {open: "'", cliBody: CLI_SQ_BODY, jsonBody: JSON_SQ_BODY},
];

// Matches whole-argument quoted CLI flags produced by shell-arg quoting, e.g.
// `"--authorization=Bearer secret"`, `'--wr_code=sec ret'`, or
// `"--wr_code=-abc'123"`.
const SENSITIVE_CLI_WHOLE_QUOTED_FLAG_REGEXES: RegExp[] = [];
for (let i = 0; i < QUOTE_VARIANTS.length; i++) {
  const q = QUOTE_VARIANTS[i];
  SENSITIVE_CLI_WHOLE_QUOTED_FLAG_REGEXES.push(
    new RegExp(
      WHOLE_QUOTED_PREFIX +
        '(' +
        q.open +
        ')(--authorization(?:[ \\t]*=[ \\t]*|[ \\t]+)(?:(?:' +
        KNOWN_AUTH_SCHEMES +
        ')[ \\t]+|(?!(?:' +
        KNOWN_AUTH_SCHEMES +
        ')(?:\\s|$))))(' +
        q.cliBody +
        ')\\2',
      'gi',
    ),
    new RegExp(
      WHOLE_QUOTED_PREFIX +
        '(' +
        q.open +
        ')(--(?:' +
        NON_AUTH_KEYS +
        ')(?:[ \\t]*=[ \\t]*|[ \\t]+))(' +
        q.cliBody +
        ')\\2',
      'gi',
    ),
  );
}

const ESCAPED_CLI_WHOLE_QUOTED_FLAG_PREFIX_REGEX = new RegExp(
  WHOLE_QUOTED_PREFIX +
    '(\\\\+)(["\'])(--authorization(?:[ \\t]*=[ \\t]*|[ \\t]+)(?:(?:' +
    KNOWN_AUTH_SCHEMES +
    ')[ \\t]+|(?!(?:' +
    KNOWN_AUTH_SCHEMES +
    ')(?:\\s|$)))|--(?:' +
    NON_AUTH_KEYS +
    ')(?:[ \\t]*=[ \\t]*|[ \\t]+))',
  'gi',
);

// Matches quoted CLI flags such as `--wr_code="secret"`, `--wr_code='ab"cd'`,
// `--wr_code="ab\"cd"`, or `--authorization="Bearer token"`.
const SENSITIVE_CLI_QUOTED_FLAG_REGEXES: readonly RegExp[] =
  QUOTE_VARIANTS.map(
    (q) =>
      new RegExp(
        BOUNDARY_PREFIX +
          '(--(?:' +
          KEY_ALTERNATION +
          ')(?:[ \\t]*=[ \\t]*|[ \\t]+))(' +
          q.open +
          ')(' +
          q.cliBody +
          ')\\3',
        'gi',
      ),
  );

const ESCAPED_CLI_QUOTED_FLAG_PREFIX_REGEX = new RegExp(
  BOUNDARY_PREFIX +
    '(--(?:' +
    KEY_ALTERNATION +
    ')(?:[ \\t]*=[ \\t]*|[ \\t]+))(\\\\+)(["\'])',
  'gi',
);

// Matches unquoted CLI flags such as `--wr_code secret`, `--wr_code=-abc:123`,
// `--authorization Bearer secret`, or `--authorization SAPISIDHASH h1`.
const SENSITIVE_CLI_FLAG_REGEXES: readonly RegExp[] = [
  new RegExp(
    BOUNDARY_PREFIX +
      '(--authorization(?:[ \\t]*=[ \\t]*|[ \\t]+)(?:' +
      KNOWN_AUTH_SCHEMES +
      ')[ \\t]+)(' +
      AUTH_PARAMS_PATTERN +
      '|' +
      TOKEN_NO_SPACE +
      '(?:[ \\t]+sapisid[0-9a-z]*hash[ \\t]+' +
      TOKEN_NO_SPACE +
      ')*)',
    'gi',
  ),
  new RegExp(
    BOUNDARY_PREFIX +
      '(--authorization(?:[ \\t]*=[ \\t]*|[ \\t]+)(?!(?:' +
      KNOWN_AUTH_SCHEMES +
      ')(?:\\s|$)))([a-z][a-z0-9._-]*[ \\t]+(?!--)(?!(?:' +
      PROSE_STOP_WORDS +
      ')' +
      STOP_WORD_BOUNDARY +
      ')' +
      TOKEN_NO_SPACE +
      '|' +
      TOKEN_NO_SPACE +
      ')',
    'gi',
  ),
  new RegExp(
    BOUNDARY_PREFIX +
      '(--(?:' +
      NON_AUTH_KEYS +
      ')(?:[ \\t]*=[ \\t]*|[ \\t]+))(' +
      TOKEN_NO_SPACE +
      ')',
    'gi',
  ),
];

const QUOTED_DOUBLE_KEY = '\\\\{0,31}"(?:' + KEY_ALTERNATION + ')\\\\{0,31}"';
const QUOTED_SINGLE_KEY = "\\\\{0,31}'(?:" + KEY_ALTERNATION + ")\\\\{0,31}'";
const QUOTED_PROP_KEY =
  '(?:' + QUOTED_DOUBLE_KEY + '|' + QUOTED_SINGLE_KEY + ')';

// Matches JSON or JS/util.inspect properties with string values (e.g.
// `"wr_code":"secret"`, `\"wr_code\":\"secret\"`, `{ wr_code: 'secret' }`,
// `Map { 'k' => 'v' }`).
const SENSITIVE_JSON_PROPERTY_REGEXES: RegExp[] = [];
for (let i = 0; i < QUOTE_VARIANTS.length; i++) {
  const q = QUOTE_VARIANTS[i];
  SENSITIVE_JSON_PROPERTY_REGEXES.push(
    new RegExp(
      BOUNDARY_PREFIX +
        '(' +
        QUOTED_PROP_KEY +
        '\\s*(?::|=>)\\s*)(' +
        q.open +
        ')(' +
        q.jsonBody +
        ')\\3',
      'gi',
    ),
    new RegExp(
      UNQUOTED_PROP_PREFIX +
        '((?:' +
        KEY_ALTERNATION +
        ')\\s*(?::|=>)\\s*)(' +
        q.open +
        ')(' +
        q.jsonBody +
        ')\\3',
      'gi',
    ),
  );
}

const ESCAPED_JSON_PROPERTY_PREFIX_REGEXES: readonly RegExp[] = [
  new RegExp(
    BOUNDARY_PREFIX + '(' + QUOTED_PROP_KEY + '\\s*(?::|=>)\\s*)(\\\\+)(["\'])',
    'gi',
  ),
  new RegExp(
    UNQUOTED_PROP_PREFIX +
      '((?:' +
      KEY_ALTERNATION +
      ')\\s*(?::|=>)\\s*)(\\\\+)(["\'])',
    'gi',
  ),
];

const JSON_SCALAR_VALUE =
  '(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?n?|true|false)(?=[\\s,)}\\];]|$)';

const SENSITIVE_JSON_SCALAR_PROPERTY_REGEXES: readonly RegExp[] = [
  new RegExp(
    BOUNDARY_PREFIX +
      '(' +
      QUOTED_PROP_KEY +
      '\\s*(?::|=>)\\s*)' +
      JSON_SCALAR_VALUE,
    'gi',
  ),
  new RegExp(
    UNQUOTED_PROP_PREFIX +
      '((?:' +
      KEY_ALTERNATION +
      ')\\s*(?::|=>)\\s*)' +
      JSON_SCALAR_VALUE,
    'gi',
  ),
];

const SENSITIVE_PROP_CONTAINER_PREFIX_REGEXES: readonly RegExp[] = [
  new RegExp(
    BOUNDARY_PREFIX + '(' + QUOTED_PROP_KEY + '\\s*(?::|=>)\\s*)(?=[\\[{])',
    'gi',
  ),
  new RegExp(
    UNQUOTED_PROP_PREFIX +
      '((?:' +
      KEY_ALTERNATION +
      ')\\s*(?::|=>)\\s*)(?=[\\[{])',
    'gi',
  ),
];

// Matches unquoted HTTP authorization headers (Bearer, Basic, Token, OAuth,
// Digest, SAPISIDHASH including multi-origin hashes, and custom schemes).
const SENSITIVE_HEADER_REGEXES: readonly RegExp[] = [
  new RegExp(
    BOUNDARY_PREFIX +
      '(authorization[ \\t]*:[ \\t]*' +
      TOKEN_AUTH_SCHEMES +
      '[ \\t]+)(' +
      TOKEN_NO_SPACE +
      ')',
    'gi',
  ),
  new RegExp(
    BOUNDARY_PREFIX +
      '(authorization[ \\t]*:[ \\t]*' +
      KEY_VAL_AUTH_SCHEMES +
      '[ \\t]+)(' +
      AUTH_PARAMS_PATTERN +
      '|' +
      TOKEN_NO_SPACE +
      '(?:[ \\t]+sapisid[0-9a-z]*hash[ \\t]+' +
      TOKEN_NO_SPACE +
      ')*)',
    'gi',
  ),
  new RegExp(
    BOUNDARY_PREFIX +
      '(authorization[ \\t]*:[ \\t]*' +
      EMPTY_PLACEHOLDER_LOOKAHEAD +
      '(?![a-z]*error:(?=[ \\t]|$))' +
      '(?!(?:' +
      KNOWN_AUTH_SCHEMES +
      ')(?:\\s|$)))([a-z][a-z0-9._-]*[ \\t]+(?:' +
      AUTH_PARAMS_PATTERN +
      '|(?!--)(?!(?:' +
      PROSE_STOP_WORDS +
      ')' +
      STOP_WORD_BOUNDARY +
      ')' +
      TOKEN_NO_SPACE +
      ')|' +
      TOKEN_NO_SPACE +
      ')',
    'gi',
  ),
];

// Matches plain unquoted `key: value` log lines for non-Authorization sensitive
// keys (horizontal whitespace only so line breaks are never crossed).
const SENSITIVE_PLAIN_KEY_COLON_REGEX = new RegExp(
  BOUNDARY_PREFIX +
    '((?:' +
    NON_AUTH_KEYS +
    ')[ \\t]*:[ \\t]*)' +
    EMPTY_PLACEHOLDER_LOOKAHEAD +
    '(' +
    TOKEN_NO_SPACE +
    ')',
  'gi',
);

// Matches JSPB map tuples serialized by log.proto(), e.g. `["wr_code","secret"]`,
// supporting opposite quotes and backslash escapes.
const SENSITIVE_JSPB_ENTRY_REGEXES: readonly RegExp[] = QUOTE_VARIANTS.map(
  (q) =>
    new RegExp(
      '(\\[\\s*' +
        QUOTED_PROP_KEY +
        '\\s*,\\s*)(' +
        q.open +
        ')(' +
        q.jsonBody +
        ')\\2(\\s*\\])',
      'gi',
    ),
);

const ESCAPED_JSPB_ENTRY_PREFIX_REGEX = new RegExp(
  '(\\[\\s*' + QUOTED_PROP_KEY + '\\s*,\\s*)(\\\\+)(["\'])',
  'gi',
);

const SENSITIVE_JSPB_SCALAR_ENTRY_REGEX = new RegExp(
  '(\\[\\s*' +
    QUOTED_PROP_KEY +
    '\\s*,\\s*)(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?n?|true|false)(\\s*\\])',
  'gi',
);

const SENSITIVE_JSPB_CONTAINER_PREFIX_REGEX = new RegExp(
  '(\\[\\s*' + QUOTED_PROP_KEY + '\\s*,\\s*)(?=[\\[{])',
  'gi',
);

function buildSensitiveKeyLookup(
  keys: readonly string[],
): Record<string, boolean> {
  const lookup: Record<string, boolean> = {};
  for (let i = 0; i < keys.length; i++) {
    lookup[keys[i].toLowerCase().replace(/[-_]/g, '')] = true;
  }
  return lookup;
}

function splitTrailingDots(rawValue: string): {value: string; suffix: string} {
  let end = rawValue.length;
  while (end > 0 && rawValue.charAt(end - 1) === '.') {
    end--;
  }
  return {
    value: rawValue.slice(0, end),
    suffix: rawValue.slice(end),
  };
}

function splitTrailingUrlSuffix(
  rawValue: string,
  followingChar: string,
): {value: string; suffix: string} {
  const dotSplit = splitTrailingDots(rawValue);
  if (followingChar === ')') {
    const lineColMatch = /:\d+:\d+$/.exec(dotSplit.value);
    if (lineColMatch && lineColMatch.index > 0) {
      return {
        value: dotSplit.value.slice(0, lineColMatch.index),
        suffix: lineColMatch[0] + dotSplit.suffix,
      };
    }
  }
  return dotSplit;
}

/**
 * Returns true if `key` matches any configured sensitive key (case-insensitive,
 * treating `-` and `_` identically).
 */
export function isSensitiveKey(key: string): boolean {
  if (!key) {
    return false;
  }
  const normalized = key.toLowerCase().replace(/[-_]/g, '');
  return Object.prototype.hasOwnProperty.call(SENSITIVE_KEY_LOOKUP, normalized);
}

/**
 * Redacts a metadata or config value for a known `key`, replacing the full
 * non-empty value if `key` is sensitive and otherwise scanning `value` as text.
 */
export function redactKeyValue(key: string, value: string): string {
  if (!value) {
    return value;
  }
  if (isSensitiveKey(key)) {
    return REDACTED_VALUE;
  }
  return redact(value);
}

/**
 * Redacts sensitive key values (`SENSITIVE_KEYS`) from log lines, URLs,
 * form bodies, CLI flags, HTTP headers, and serialized JSON/JSPB payloads while
 * preserving surrounding structure.
 */
export function redact(text: string): string {
  if (!text || !SENSITIVE_PREFILTER_REGEX.test(text)) {
    return text;
  }

  let redacted = text;
  for (let i = 0; i < SENSITIVE_PARAM_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_PARAM_REGEXES[i],
      (
        match: string,
        prefix: string,
        keyEq: string,
        rawValue: string,
        offset: number,
        fullString: string,
      ) => {
        const followingChar = fullString.charAt(offset + match.length);
        const split = splitTrailingUrlSuffix(rawValue, followingChar);
        if (!split.value) {
          return match;
        }
        return prefix + keyEq + REDACTED_VALUE + split.suffix;
      },
    );
  }

  const hasBackslash = redacted.indexOf('\\') >= 0;

  for (let i = 0; i < SENSITIVE_CLI_WHOLE_QUOTED_FLAG_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_CLI_WHOLE_QUOTED_FLAG_REGEXES[i],
      (
        match: string,
        prefix: string,
        quote: string,
        flagSep: string,
        rawValue: string,
      ) => {
        const split = splitTrailingDots(rawValue);
        if (!split.value) {
          return match;
        }
        return prefix + quote + flagSep + REDACTED_VALUE + split.suffix + quote;
      },
    );
  }
  if (hasBackslash) {
    redacted = replaceEscapedWholeQuotedCliFlags(redacted);
  }

  for (let i = 0; i < SENSITIVE_CLI_QUOTED_FLAG_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_CLI_QUOTED_FLAG_REGEXES[i],
      (
        match: string,
        prefix: string,
        flagSep: string,
        quote: string,
        rawValue: string,
      ) => {
        const split = splitTrailingDots(rawValue);
        if (!split.value) {
          return match;
        }
        return prefix + flagSep + quote + REDACTED_VALUE + split.suffix + quote;
      },
    );
  }
  if (hasBackslash) {
    redacted = replaceEscapedQuotedValues(
      redacted,
      ESCAPED_CLI_QUOTED_FLAG_PREFIX_REGEX,
      /* allowNewlines= */ false,
      /* stripTrailingDots= */ true,
      /* requireClosingBracket= */ false,
    );
  }

  for (let i = 0; i < SENSITIVE_CLI_FLAG_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_CLI_FLAG_REGEXES[i],
      (match: string, prefix: string, flagSep: string, rawValue: string) => {
        if (
          i > 0 &&
          flagSep.indexOf('=') === -1 &&
          (rawValue.slice(0, 2) === '--' || /^-[a-z]$/i.test(rawValue))
        ) {
          return match;
        }
        const split = splitTrailingDots(rawValue);
        if (!split.value) {
          return match;
        }
        return prefix + flagSep + REDACTED_VALUE + split.suffix;
      },
    );
  }

  for (let i = 0; i < SENSITIVE_JSON_PROPERTY_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_JSON_PROPERTY_REGEXES[i],
      `$1$2$3${REDACTED_VALUE}$3`,
    );
  }
  if (hasBackslash) {
    for (let i = 0; i < ESCAPED_JSON_PROPERTY_PREFIX_REGEXES.length; i++) {
      redacted = replaceEscapedQuotedValues(
        redacted,
        ESCAPED_JSON_PROPERTY_PREFIX_REGEXES[i],
        /* allowNewlines= */ true,
        /* stripTrailingDots= */ false,
        /* requireClosingBracket= */ false,
      );
    }
  }

  redacted = redactSensitiveContainerValues(redacted);

  for (let i = 0; i < SENSITIVE_JSON_SCALAR_PROPERTY_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_JSON_SCALAR_PROPERTY_REGEXES[i],
      `$1$2${REDACTED_VALUE}`,
    );
  }

  for (let i = 0; i < SENSITIVE_HEADER_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_HEADER_REGEXES[i],
      (match: string, prefix: string, headerPrefix: string, rawValue: string) => {
        const split = splitTrailingDots(rawValue);
        if (!split.value) {
          return match;
        }
        return prefix + headerPrefix + REDACTED_VALUE + split.suffix;
      },
    );
  }

  redacted = redacted.replace(
    SENSITIVE_PLAIN_KEY_COLON_REGEX,
    (match: string, prefix: string, keyPrefix: string, rawValue: string) => {
      const split = splitTrailingDots(rawValue);
      if (!split.value) {
        return match;
      }
      return prefix + keyPrefix + REDACTED_VALUE + split.suffix;
    },
  );

  for (let i = 0; i < SENSITIVE_JSPB_ENTRY_REGEXES.length; i++) {
    redacted = redacted.replace(
      SENSITIVE_JSPB_ENTRY_REGEXES[i],
      `$1$2${REDACTED_VALUE}$2$4`,
    );
  }
  if (hasBackslash) {
    redacted = replaceEscapedQuotedValues(
      redacted,
      ESCAPED_JSPB_ENTRY_PREFIX_REGEX,
      /* allowNewlines= */ true,
      /* stripTrailingDots= */ false,
      /* requireClosingBracket= */ true,
    );
  }

  redacted = redacted.replace(
    SENSITIVE_JSPB_SCALAR_ENTRY_REGEX,
    `$1${REDACTED_VALUE}$3`,
  );

  return redacted;
}

function countPrecedingBackslashes(text: string, quotePos: number): number {
  let count = 0;
  let p = quotePos - 1;
  while (p >= 0 && text.charAt(p) === '\\') {
    count++;
    p--;
  }
  return count;
}

function isClosingQuoteBackslashCount(
  openBackslashes: number,
  candidateBackslashes: number,
): boolean {
  if (candidateBackslashes < openBackslashes) {
    return false;
  }
  // Repeated JSON.stringify turns quotes into 0, 1, 3, 7, 15... backslashes
  // (`2^d - 1`), and an extra escaped literal backslash before a closing quote
  // adds `2^d = openBackslashes + 1` pairs (i.e. period `2 * (k + 1)`).
  if ((openBackslashes & (openBackslashes + 1)) === 0) {
    return (
      (candidateBackslashes - openBackslashes) %
        (2 * (openBackslashes + 1)) ===
      0
    );
  }
  return candidateBackslashes === openBackslashes;
}

function findQuotedEnd(
  text: string,
  startQuotePos: number,
  backslashCount: number,
  quoteChar: string,
  limit: number,
  allowNewlines = true,
): number {
  for (let i = startQuotePos + 1; i < limit; i++) {
    const ch = text.charAt(i);
    if (!allowNewlines && (ch === '\r' || ch === '\n')) {
      return -1;
    }
    if (ch === quoteChar) {
      const m = countPrecedingBackslashes(text, i);
      if (isClosingQuoteBackslashCount(backslashCount, m)) {
        return i;
      }
    }
  }
  return -1;
}

function replaceEscapedWholeQuotedCliFlags(text: string): string {
  const regex = ESCAPED_CLI_WHOLE_QUOTED_FLAG_PREFIX_REGEX;
  regex.lastIndex = 0;
  let out = '';
  let copiedUntil = 0;
  let remainingBudget = text.length + 1024;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const matchBodyStart = match.index + match[1].length;
    if (matchBodyStart < copiedUntil) {
      regex.lastIndex = copiedUntil;
      continue;
    }
    const backslashCount = match[2].length;
    const quoteChar = match[3];
    const openQuotePos = matchBodyStart + backslashCount;
    const valueStart = match.index + match[0].length;
    const limit = Math.min(text.length, valueStart + remainingBudget);
    const endQuotePos = findQuotedEnd(
      text,
      openQuotePos,
      backslashCount,
      quoteChar,
      limit,
      /* allowNewlines= */ false,
    );
    if (endQuotePos < 0) {
      remainingBudget -= Math.max(1, limit - valueStart);
      if (remainingBudget <= 0) {
        break;
      }
      continue;
    }
    const closeBackslashStart = endQuotePos - backslashCount;
    if (closeBackslashStart <= valueStart) {
      regex.lastIndex = endQuotePos + 1;
      continue;
    }
    const rawValue = text.slice(valueStart, closeBackslashStart);
    const split = splitTrailingDots(rawValue);
    if (!split.value) {
      regex.lastIndex = endQuotePos + 1;
      continue;
    }
    out +=
      text.slice(copiedUntil, valueStart) +
      REDACTED_VALUE +
      split.suffix +
      text.slice(closeBackslashStart, endQuotePos + 1);
    copiedUntil = endQuotePos + 1;
    regex.lastIndex = endQuotePos;
  }
  if (copiedUntil === 0) {
    return text;
  }
  return out + text.slice(copiedUntil);
}

function replaceEscapedQuotedValues(
  text: string,
  regex: RegExp,
  allowNewlines: boolean,
  stripTrailingDots: boolean,
  requireClosingBracket: boolean,
): string {
  regex.lastIndex = 0;
  let out = '';
  let copiedUntil = 0;
  let remainingBudget = text.length + 1024;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const matchBodyStart = match.index + match[1].length;
    if (matchBodyStart < copiedUntil) {
      regex.lastIndex = copiedUntil;
      continue;
    }
    const backslashCount = match[match.length - 2].length;
    const quoteChar = match[match.length - 1];
    const openQuotePos = match.index + match[0].length - 1;
    const valueStart = openQuotePos + 1;
    const limit = Math.min(text.length, valueStart + remainingBudget);
    const endQuotePos = findQuotedEnd(
      text,
      openQuotePos,
      backslashCount,
      quoteChar,
      limit,
      allowNewlines,
    );
    if (endQuotePos < 0) {
      remainingBudget -= Math.max(1, limit - valueStart);
      if (remainingBudget <= 0) {
        break;
      }
      continue;
    }
    if (requireClosingBracket) {
      let after = endQuotePos + 1;
      while (after < text.length && /\s/.test(text.charAt(after))) {
        after++;
      }
      if (after >= text.length || text.charAt(after) !== ']') {
        regex.lastIndex = endQuotePos + 1;
        continue;
      }
    }
    const closeBackslashStart = endQuotePos - backslashCount;
    if (closeBackslashStart <= valueStart) {
      regex.lastIndex = endQuotePos + 1;
      continue;
    }
    const rawValue = text.slice(valueStart, closeBackslashStart);
    const split = stripTrailingDots
      ? splitTrailingDots(rawValue)
      : {value: rawValue, suffix: ''};
    if (!split.value) {
      regex.lastIndex = endQuotePos + 1;
      continue;
    }
    out +=
      text.slice(copiedUntil, valueStart) +
      REDACTED_VALUE +
      split.suffix +
      text.slice(closeBackslashStart, endQuotePos + 1);
    copiedUntil = endQuotePos + 1;
    regex.lastIndex = endQuotePos;
  }
  if (copiedUntil === 0) {
    return text;
  }
  return out + text.slice(copiedUntil);
}

function findBalancedContainerEnd(
  text: string,
  openPos: number,
  lastCloseBracket: number,
  lastCloseBrace: number,
  maxEnd: number,
): {endPos: number; steps: number} {
  const openChar = text.charAt(openPos);
  const firstClose = openChar === '[' ? ']' : '}';
  if (
    (firstClose === ']' && openPos >= lastCloseBracket) ||
    (firstClose === '}' && openPos >= lastCloseBrace)
  ) {
    return {endPos: -1, steps: 1};
  }
  const stack: string[] = [firstClose];
  const limit = Math.min(text.length, maxEnd);
  let i = openPos + 1;
  while (i < limit) {
    const ch = text.charAt(i);
    if (ch === '\\') {
      let k = 0;
      while (i + k < limit && text.charAt(i + k) === '\\') {
        k++;
      }
      if (i + k < limit) {
        const nextCh = text.charAt(i + k);
        if (nextCh === '"' || nextCh === "'") {
          const endQuote = findQuotedEnd(text, i + k, k, nextCh, limit, true);
          if (endQuote < 0) {
            return {endPos: -1, steps: limit - openPos};
          }
          i = endQuote + 1;
          continue;
        }
      }
      i += k > 0 ? k : 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const endQuote = findQuotedEnd(text, i, 0, ch, limit, true);
      if (endQuote < 0) {
        return {endPos: -1, steps: limit - openPos};
      }
      i = endQuote + 1;
      continue;
    }
    if (ch === '[') {
      stack.push(']');
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === ']' || ch === '}') {
      if (stack.pop() !== ch) {
        return {endPos: -1, steps: i - openPos + 1};
      }
      if (stack.length === 0) {
        return {endPos: i, steps: i - openPos + 1};
      }
    }
    i++;
  }
  return {endPos: -1, steps: limit - openPos};
}

function replaceContainerMatches(
  text: string,
  prefixRegex: RegExp,
  requireClosingBracket: boolean,
): string {
  const lastCloseBracket = text.lastIndexOf(']');
  const lastCloseBrace = text.lastIndexOf('}');
  if (lastCloseBracket < 0 && lastCloseBrace < 0) {
    return text;
  }
  prefixRegex.lastIndex = 0;
  let out = '';
  let copiedUntil = 0;
  let remainingFailureBudget = text.length + 1024;
  let match: RegExpExecArray | null;
  while ((match = prefixRegex.exec(text)) !== null) {
    const openPos = match.index + match[0].length;
    if (openPos < copiedUntil) {
      prefixRegex.lastIndex = copiedUntil;
      continue;
    }
    const res = findBalancedContainerEnd(
      text,
      openPos,
      lastCloseBracket,
      lastCloseBrace,
      Math.min(text.length, openPos + remainingFailureBudget),
    );
    if (res.endPos < 0) {
      remainingFailureBudget -= res.steps;
      if (remainingFailureBudget <= 0) {
        break;
      }
      continue;
    }
    if (requireClosingBracket) {
      let after = res.endPos + 1;
      while (after < text.length && /\s/.test(text.charAt(after))) {
        after++;
      }
      if (after >= text.length || text.charAt(after) !== ']') {
        continue;
      }
    }
    out += text.slice(copiedUntil, openPos) + REDACTED_VALUE;
    copiedUntil = res.endPos + 1;
    prefixRegex.lastIndex = copiedUntil;
  }
  if (copiedUntil === 0) {
    return text;
  }
  return out + text.slice(copiedUntil);
}

function redactSensitiveContainerValues(text: string): string {
  if (text.indexOf('[') < 0 && text.indexOf('{') < 0) {
    return text;
  }
  let updated = text;
  for (let i = 0; i < SENSITIVE_PROP_CONTAINER_PREFIX_REGEXES.length; i++) {
    updated = replaceContainerMatches(
      updated,
      SENSITIVE_PROP_CONTAINER_PREFIX_REGEXES[i],
      false,
    );
  }
  return replaceContainerMatches(
    updated,
    SENSITIVE_JSPB_CONTAINER_PREFIX_REGEX,
    true,
  );
}

function redactCustomToString(
  value: object,
  ignoreProtoToString?: unknown,
): string | undefined {
  try {
    const withToString = value as {toString?: () => unknown};
    if (
      typeof withToString.toString !== 'function' ||
      withToString.toString === Object.prototype.toString ||
      withToString.toString === Array.prototype.toString ||
      (ignoreProtoToString !== undefined &&
        withToString.toString === ignoreProtoToString)
    ) {
      return undefined;
    }
    const rendered = String(value);
    const redacted = redact(rendered);
    return redacted !== rendered ? redacted : undefined;
  } catch {
    return undefined;
  }
}

const MAX_REDACT_DEPTH = 32;
const MAX_SCOPED_CYCLE_EVICTIONS = 4096;

interface RedactResult {
  readonly value: unknown;
  readonly changed: boolean;
  readonly cycleMask: number;
  readonly truncated: boolean;
  readonly cachedAtDepth: number;
}

interface RedactTraversalState {
  readonly normalMemo: Map<object, RedactResult> | undefined;
  readonly breakCyclesMemo: Map<object, RedactResult> | undefined;
  readonly normalBuckets: Array<object[] | undefined>;
  readonly breakCyclesBuckets: Array<object[] | undefined>;
  remainingCycleEvictions: number;
}

interface ObjectEntry {
  key: string;
  propVal: unknown;
  res: RedactResult;
}

function createRedactTraversalState(): RedactTraversalState {
  const hasMap = typeof Map === 'function';
  return {
    normalMemo: hasMap ? new Map<object, RedactResult>() : undefined,
    breakCyclesMemo: hasMap ? new Map<object, RedactResult>() : undefined,
    normalBuckets: [],
    breakCyclesBuckets: [],
    remainingCycleEvictions: MAX_SCOPED_CYCLE_EVICTIONS,
  };
}

function lowMask(maxIdx: number): number {
  if (maxIdx < 0) {
    return 0;
  }
  if (maxIdx >= 31) {
    return -1;
  }
  if (maxIdx === 30) {
    return 0x7fffffff;
  }
  return (1 << (maxIdx + 1)) - 1;
}

function highestBitIndex(mask: number): number {
  if (mask < 0) {
    return 31;
  }
  let bit = 0;
  let shifted = mask;
  while (shifted > 1) {
    shifted >>= 1;
    bit++;
  }
  return bit;
}

function evictBucket(
  buckets: Array<object[] | undefined>,
  depth: number,
  memo: Map<object, RedactResult> | undefined,
  state: RedactTraversalState,
): void {
  const bucket = buckets[depth];
  if (bucket === undefined) {
    return;
  }
  buckets[depth] = undefined;
  if (memo !== undefined) {
    for (let i = 0; i < bucket.length; i++) {
      memo.delete(bucket[i]);
    }
  }
  state.remainingCycleEvictions -= bucket.length;
}

function getSafeObjectTag(value: object): string | undefined {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return undefined;
  }
}

function isOpaqueBinaryOrHostObject(value: object, tag: string | undefined): boolean {
  if (tag === undefined) {
    return true;
  }
  if (
    typeof ArrayBuffer === 'function' &&
    (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
  ) {
    return true;
  }
  if (value instanceof Date) {
    return true;
  }
  if (
    tag === '[object ArrayBuffer]' ||
    tag === '[object SharedArrayBuffer]' ||
    tag === '[object DataView]' ||
    tag === '[object Date]' ||
    tag === '[object WeakMap]' ||
    tag === '[object WeakSet]' ||
    tag === '[object Promise]' ||
    tag === '[object Blob]' ||
    tag === '[object File]' ||
    tag === '[object Window]' ||
    tag === '[object global]'
  ) {
    return true;
  }
  if (tag === '[object Event]') {
    return true;
  }
  if (tag.length > 6 && tag.slice(-6) === 'Event]') {
    try {
      const ev = value as {preventDefault?: unknown; bubbles?: unknown};
      if (
        typeof ev.preventDefault === 'function' &&
        typeof ev.bubbles === 'boolean'
      ) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function isFastToStringHostObject(value: object): boolean {
  if (value instanceof RegExp) {
    return true;
  }
  try {
    const node = value as {nodeType?: unknown; nodeName?: unknown};
    return typeof node.nodeType === 'number' && typeof node.nodeName === 'string';
  } catch {
    return true;
  }
}

function copyChildValue(
  rawChild: unknown,
  res: RedactResult,
  ancestors: object[],
  currentDepth: number,
  state: RedactTraversalState,
): unknown {
  if (!res.changed && (res.cycleMask & lowMask(currentDepth)) !== 0) {
    return redactValueInternal(rawChild, ancestors, true, state).value;
  }
  return res.value;
}

function redactObjectProperties(
  obj: object,
  ancestors: object[],
  currentDepth: number,
  breakAllAncestorCycles: boolean,
  forceCopy: boolean,
  state: RedactTraversalState,
): {
  value: Record<string, unknown>;
  changed: boolean;
  cycleMask: number;
  truncated: boolean;
} {
  let keys: string[];
  try {
    keys = Object.keys(obj);
  } catch {
    return {value: {}, changed: false, cycleMask: 0, truncated: false};
  }
  const source = obj as Record<string, unknown>;
  const entries: ObjectEntry[] = [];
  let changed = false;
  let cycleMask = 0;
  let truncated = false;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    let propVal: unknown;
    try {
      propVal = source[key];
    } catch {
      continue;
    }
    if (isSensitiveKey(key)) {
      if (propVal != null && propVal !== '' && propVal !== REDACTED_VALUE) {
        entries.push({
          key,
          propVal,
          res: {
            value: REDACTED_VALUE,
            changed: true,
            cycleMask: 0,
            truncated: false,
            cachedAtDepth: currentDepth + 1,
          },
        });
        changed = true;
      } else {
        entries.push({
          key,
          propVal,
          res: {
            value: propVal,
            changed: false,
            cycleMask: 0,
            truncated: false,
            cachedAtDepth: currentDepth + 1,
          },
        });
      }
    } else {
      const res = redactValueInternal(
        propVal,
        ancestors,
        breakAllAncestorCycles,
        state,
      );
      if (res.changed) {
        changed = true;
      }
      cycleMask |= res.cycleMask;
      if (res.truncated) {
        truncated = true;
      }
      entries.push({key, propVal, res});
    }
  }
  if (!changed && !forceCopy) {
    return {value: {}, changed: false, cycleMask, truncated};
  }
  const sanitized: Record<string, unknown> = {};
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    sanitized[entry.key] = copyChildValue(
      entry.propVal,
      entry.res,
      ancestors,
      currentDepth,
      state,
    );
  }
  return {value: sanitized, changed, cycleMask, truncated};
}

function buildRedactedErrorInstance(
  originalError: Error,
  redactedName: string,
  redactedMessage: string,
  rawName: string,
  rawMessage: string,
  rawStack: string | undefined,
  redactedStack: string | undefined,
  customErrorString: string | undefined,
  sanitizedProps?: Record<string, unknown>,
  hasCause?: boolean,
  sanitizedCause?: unknown,
  hasErrors?: boolean,
  sanitizedErrors?: unknown[],
  errorsEnumerable?: boolean,
): Error {
  let errCopy: Error | undefined;
  if (hasErrors && sanitizedErrors !== undefined) {
    try {
      const proto =
        typeof Object.getPrototypeOf === 'function'
          ? (Object.getPrototypeOf(originalError) as unknown)
          : undefined;
      const protoCtor =
        proto != null && typeof proto === 'object'
          ? (proto as {constructor?: unknown}).constructor
          : undefined;
      if (
        typeof protoCtor === 'function' &&
        protoCtor !== Error &&
        (protoCtor as {name?: unknown}).name === 'AggregateError'
      ) {
        const aggregateCtor = protoCtor as new (
          errors: unknown[],
          message?: string,
        ) => Error;
        errCopy = new aggregateCtor(sanitizedErrors, redactedMessage);
      }
    } catch {
      errCopy = undefined;
    }
  }
  if (errCopy === undefined) {
    errCopy = new Error(redactedMessage);
  }
  Object.defineProperty(errCopy, 'name', {
    value: redactedName,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  if (rawStack !== undefined && redactedStack !== undefined) {
    const missingHeader =
      (rawMessage !== '' && rawStack.indexOf(rawMessage) < 0) ||
      (rawMessage === '' && rawName !== '' && rawStack.indexOf(rawName) < 0);
    let formattedStack = redactedStack;
    if (missingHeader) {
      const header =
        redactedName && redactedMessage
          ? `${redactedName}: ${redactedMessage}`
          : redactedMessage || redactedName;
      formattedStack = `${header}\n${redactedStack}`;
    }
    Object.defineProperty(errCopy, 'stack', {
      value: formattedStack,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } else {
    Object.defineProperty(errCopy, 'stack', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  if (hasCause) {
    Object.defineProperty(errCopy, 'cause', {
      value: sanitizedCause,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  if (hasErrors) {
    Object.defineProperty(errCopy, 'errors', {
      value: sanitizedErrors,
      writable: true,
      configurable: true,
      enumerable: Boolean(errorsEnumerable),
    });
  }
  if (sanitizedProps !== undefined) {
    const propKeys = Object.keys(sanitizedProps);
    for (let i = 0; i < propKeys.length; i++) {
      const key = propKeys[i];
      if (
        key !== 'name' &&
        key !== 'message' &&
        key !== 'stack' &&
        key !== 'cause' &&
        (!hasErrors || key !== 'errors') &&
        key !== 'toString'
      ) {
        (errCopy as unknown as Record<string, unknown>)[key] =
          sanitizedProps[key];
      }
    }
  }
  if (customErrorString !== undefined) {
    Object.defineProperty(errCopy, 'toString', {
      value: () => customErrorString,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  return errCopy;
}

function redactErrorValue(
  value: Error,
  ancestors: object[],
  currentDepth: number,
  skipRecursion: boolean,
  breakAllAncestorCycles: boolean,
  state: RedactTraversalState,
): RedactResult {
  let rawName = '';
  let rawMessage = '';
  let rawStack: string | undefined;
  let hasCause = false;
  let rawCause: unknown;
  let hasErrors = false;
  let rawErrors: unknown[] | undefined;
  let errorsEnumerable = false;
  try {
    rawName =
      typeof value.name === 'string'
        ? value.name
        : String(value.name != null ? value.name : '');
    rawMessage = typeof value.message === 'string' ? value.message : '';
    rawStack = typeof value.stack === 'string' ? value.stack : undefined;
    if (!skipRecursion && 'cause' in value) {
      hasCause = true;
      rawCause = (value as {cause?: unknown}).cause;
    }
    if ('errors' in value) {
      const candidateErrors = (value as {errors?: unknown}).errors;
      if (Array.isArray(candidateErrors)) {
        hasErrors = true;
        rawErrors = candidateErrors;
        const errorsDesc = Object.getOwnPropertyDescriptor(value, 'errors');
        errorsEnumerable = Boolean(errorsDesc && errorsDesc.enumerable);
      }
    }
  } catch {
    // Ignore errors thrown by non-standard Error property getters.
  }

  const redactedName = redact(rawName);
  const redactedMessage = redact(rawMessage);
  const redactedStack = rawStack !== undefined ? redact(rawStack) : undefined;
  const causeRes = hasCause
    ? redactValueInternal(rawCause, ancestors, breakAllAncestorCycles, state)
    : undefined;
  const errorsRes =
    !skipRecursion && hasErrors && rawErrors !== undefined
      ? redactValueInternal(rawErrors, ancestors, breakAllAncestorCycles, state)
      : undefined;
  const ownResult = skipRecursion
    ? {value: {}, changed: false, cycleMask: 0, truncated: false}
    : redactObjectProperties(
        value,
        ancestors,
        currentDepth,
        breakAllAncestorCycles,
        false,
        state,
      );
  const customErrorString = redactCustomToString(
    value,
    Error.prototype.toString,
  );

  const nameChanged = redactedName !== rawName;
  const messageChanged = redactedMessage !== rawMessage;
  const stackChanged = redactedStack !== rawStack;
  const causeChanged = causeRes !== undefined && causeRes.changed;
  const errorsChanged = errorsRes !== undefined && errorsRes.changed;
  const anyChanged =
    nameChanged ||
    messageChanged ||
    stackChanged ||
    causeChanged ||
    errorsChanged ||
    ownResult.changed ||
    customErrorString !== undefined;

  let cycleMask = ownResult.cycleMask;
  if (causeRes !== undefined) {
    cycleMask |= causeRes.cycleMask;
  }
  if (errorsRes !== undefined) {
    cycleMask |= errorsRes.cycleMask;
  }
  const truncated =
    skipRecursion ||
    ownResult.truncated ||
    (causeRes !== undefined && causeRes.truncated) ||
    (errorsRes !== undefined && errorsRes.truncated);

  if (!anyChanged) {
    return {
      value,
      changed: false,
      cycleMask,
      truncated,
      cachedAtDepth: currentDepth,
    };
  }

  const sanitizedProps = skipRecursion
    ? undefined
    : ownResult.changed
      ? ownResult.value
      : redactObjectProperties(
          value,
          ancestors,
          currentDepth,
          breakAllAncestorCycles ||
            (ownResult.cycleMask & lowMask(currentDepth)) !== 0,
          /* forceCopy= */ true,
          state,
        ).value;
  const sanitizedCause =
    hasCause && causeRes !== undefined
      ? copyChildValue(rawCause, causeRes, ancestors, currentDepth, state)
      : undefined;
  let sanitizedErrors: unknown[] | undefined;
  if (hasErrors && rawErrors !== undefined) {
    if (errorsRes !== undefined) {
      const copied = copyChildValue(
        rawErrors,
        errorsRes,
        ancestors,
        currentDepth,
        state,
      );
      sanitizedErrors = Array.isArray(copied) ? copied : [REDACTED_VALUE];
    } else {
      sanitizedErrors = rawErrors.length > 0 ? [REDACTED_VALUE] : [];
    }
  }
  const errCopy = buildRedactedErrorInstance(
    value,
    redactedName,
    redactedMessage,
    rawName,
    rawMessage,
    rawStack,
    redactedStack,
    customErrorString,
    sanitizedProps,
    hasCause,
    sanitizedCause,
    hasErrors,
    sanitizedErrors,
    errorsEnumerable,
  );
  return {
    value: errCopy,
    changed: true,
    cycleMask,
    truncated,
    cachedAtDepth: currentDepth,
  };
}

function redactValueInternal(
  value: unknown,
  ancestors: object[],
  breakAllAncestorCycles: boolean,
  state: RedactTraversalState,
): RedactResult {
  const entryDepth = ancestors.length;
  if (typeof value === 'string') {
    const redacted = redact(value);
    return {
      value: redacted,
      changed: redacted !== value,
      cycleMask: 0,
      truncated: false,
      cachedAtDepth: entryDepth,
    };
  }
  if (value == null || typeof value !== 'object') {
    return {
      value,
      changed: false,
      cycleMask: 0,
      truncated: false,
      cachedAtDepth: entryDepth,
    };
  }
  const cycleIdx = ancestors.indexOf(value);
  if (cycleIdx >= 0) {
    return {
      value: '[Circular]',
      changed: breakAllAncestorCycles,
      cycleMask: 1 << cycleIdx,
      truncated: false,
      cachedAtDepth: entryDepth,
    };
  }
  const activeMemo = breakAllAncestorCycles
    ? state.breakCyclesMemo
    : state.normalMemo;
  if (activeMemo !== undefined) {
    const cached = activeMemo.get(value);
    if (
      cached !== undefined &&
      (!cached.truncated || entryDepth >= cached.cachedAtDepth)
    ) {
      return cached;
    }
  }
  if (breakAllAncestorCycles && state.normalMemo !== undefined) {
    const normalCached = state.normalMemo.get(value);
    if (
      normalCached !== undefined &&
      (!normalCached.truncated || entryDepth >= normalCached.cachedAtDepth) &&
      normalCached.cycleMask === 0 &&
      !normalCached.changed
    ) {
      return normalCached;
    }
  }

  const objTag = getSafeObjectTag(value);
  if (isOpaqueBinaryOrHostObject(value, objTag)) {
    return {
      value,
      changed: false,
      cycleMask: 0,
      truncated: false,
      cachedAtDepth: entryDepth,
    };
  }

  if (
    entryDepth >= MAX_REDACT_DEPTH ||
    state.remainingCycleEvictions <= 0
  ) {
    if (value instanceof Error) {
      return redactErrorValue(
        value,
        ancestors,
        entryDepth,
        /* skipRecursion= */ true,
        breakAllAncestorCycles,
        state,
      );
    }
    const customAtLimit = redactCustomToString(value);
    return customAtLimit !== undefined
      ? {
          value: customAtLimit,
          changed: true,
          cycleMask: 0,
          truncated: true,
          cachedAtDepth: entryDepth,
        }
      : {
          value,
          changed: false,
          cycleMask: 0,
          truncated: true,
          cachedAtDepth: entryDepth,
        };
  }

  const currentDepth = entryDepth;
  ancestors.push(value);
  try {
    if (!(value instanceof Error) && isFastToStringHostObject(value)) {
      const customHostString = redactCustomToString(value);
      return customHostString !== undefined
        ? {
            value: customHostString,
            changed: true,
            cycleMask: 0,
            truncated: false,
            cachedAtDepth: currentDepth,
          }
        : {
            value,
            changed: false,
            cycleMask: 0,
            truncated: false,
            cachedAtDepth: currentDepth,
          };
    }

    let result: RedactResult;
    if (Array.isArray(value)) {
      let changed = false;
      let cycleMask = 0;
      let truncated = false;
      const itemResults = new Array<RedactResult>(value.length);
      for (let i = 0; i < value.length; i++) {
        const res = redactValueInternal(
          value[i],
          ancestors,
          breakAllAncestorCycles,
          state,
        );
        if (res.changed) {
          changed = true;
        }
        cycleMask |= res.cycleMask;
        if (res.truncated) {
          truncated = true;
        }
        itemResults[i] = res;
      }
      if (!changed) {
        result = {
          value,
          changed: false,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      } else {
        const copy = new Array<unknown>(value.length);
        for (let i = 0; i < value.length; i++) {
          copy[i] = copyChildValue(
            value[i],
            itemResults[i],
            ancestors,
            currentDepth,
            state,
          );
        }
        result = {
          value: copy,
          changed: true,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      }
    } else if (typeof Map === 'function' && value instanceof Map) {
      let changed = false;
      let cycleMask = 0;
      let truncated = false;
      const entries: Array<{
        rawKey: unknown;
        keyRes: RedactResult;
        rawVal: unknown;
        valRes: RedactResult;
      }> = [];
      value.forEach((v: unknown, k: unknown) => {
        const keyRes = redactValueInternal(
          k,
          ancestors,
          breakAllAncestorCycles,
          state,
        );
        let valRes: RedactResult;
        if (typeof k === 'string' && isSensitiveKey(k)) {
          if (v != null && v !== '' && v !== REDACTED_VALUE) {
            valRes = {
              value: REDACTED_VALUE,
              changed: true,
              cycleMask: 0,
              truncated: false,
              cachedAtDepth: currentDepth + 1,
            };
          } else {
            valRes = {
              value: v,
              changed: false,
              cycleMask: 0,
              truncated: false,
              cachedAtDepth: currentDepth + 1,
            };
          }
        } else {
          valRes = redactValueInternal(
            v,
            ancestors,
            breakAllAncestorCycles,
            state,
          );
        }
        if (keyRes.changed || valRes.changed) {
          changed = true;
        }
        cycleMask |= keyRes.cycleMask | valRes.cycleMask;
        if (keyRes.truncated || valRes.truncated) {
          truncated = true;
        }
        entries.push({rawKey: k, keyRes, rawVal: v, valRes});
      });
      if (!changed) {
        result = {
          value,
          changed: false,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      } else {
        const nextMap = new Map<unknown, unknown>();
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          nextMap.set(
            copyChildValue(
              entry.rawKey,
              entry.keyRes,
              ancestors,
              currentDepth,
              state,
            ),
            copyChildValue(
              entry.rawVal,
              entry.valRes,
              ancestors,
              currentDepth,
              state,
            ),
          );
        }
        result = {
          value: nextMap,
          changed: true,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      }
    } else if (typeof Set === 'function' && value instanceof Set) {
      let changed = false;
      let cycleMask = 0;
      let truncated = false;
      const itemEntries: Array<{rawItem: unknown; res: RedactResult}> = [];
      value.forEach((v: unknown) => {
        const res = redactValueInternal(
          v,
          ancestors,
          breakAllAncestorCycles,
          state,
        );
        if (res.changed) {
          changed = true;
        }
        cycleMask |= res.cycleMask;
        if (res.truncated) {
          truncated = true;
        }
        itemEntries.push({rawItem: v, res});
      });
      if (!changed) {
        result = {
          value,
          changed: false,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      } else {
        const nextSet = new Set<unknown>();
        for (let i = 0; i < itemEntries.length; i++) {
          nextSet.add(
            copyChildValue(
              itemEntries[i].rawItem,
              itemEntries[i].res,
              ancestors,
              currentDepth,
              state,
            ),
          );
        }
        result = {
          value: nextSet,
          changed: true,
          cycleMask,
          truncated,
          cachedAtDepth: currentDepth,
        };
      }
    } else if (value instanceof Error) {
      result = redactErrorValue(
        value,
        ancestors,
        currentDepth,
        /* skipRecursion= */ false,
        breakAllAncestorCycles,
        state,
      );
    } else {
      const customString = redactCustomToString(value);
      const ownResult = redactObjectProperties(
        value,
        ancestors,
        currentDepth,
        breakAllAncestorCycles,
        false,
        state,
      );

      if (customString !== undefined && !ownResult.changed) {
        result = {
          value: customString,
          changed: true,
          cycleMask: ownResult.cycleMask,
          truncated: ownResult.truncated,
          cachedAtDepth: currentDepth,
        };
      } else if (customString !== undefined && ownResult.changed) {
        ownResult.value['toString'] = () => customString;
        result = {
          value: ownResult.value,
          changed: true,
          cycleMask: ownResult.cycleMask,
          truncated: ownResult.truncated,
          cachedAtDepth: currentDepth,
        };
      } else if (ownResult.changed) {
        result = {
          value: ownResult.value,
          changed: true,
          cycleMask: ownResult.cycleMask,
          truncated: ownResult.truncated,
          cachedAtDepth: currentDepth,
        };
      } else {
        result = {
          value,
          changed: false,
          cycleMask: ownResult.cycleMask,
          truncated: ownResult.truncated,
          cachedAtDepth: currentDepth,
        };
      }
    }

    const externalCycleMask = result.cycleMask & ~(1 << currentDepth);
    const storedResult: RedactResult = {
      value: result.value,
      changed: result.changed,
      cycleMask: externalCycleMask,
      truncated: result.truncated,
      cachedAtDepth: currentDepth,
    };
    if (activeMemo !== undefined) {
      activeMemo.set(value, storedResult);
      if (externalCycleMask !== 0) {
        const ownerDepth = highestBitIndex(externalCycleMask);
        const activeBuckets = breakAllAncestorCycles
          ? state.breakCyclesBuckets
          : state.normalBuckets;
        let bucket = activeBuckets[ownerDepth];
        if (bucket === undefined) {
          bucket = [];
          activeBuckets[ownerDepth] = bucket;
        }
        bucket.push(value);
      }
    }
    return storedResult;
  } finally {
    ancestors.pop();
    evictBucket(state.normalBuckets, currentDepth, state.normalMemo, state);
    evictBucket(
      state.breakCyclesBuckets,
      currentDepth,
      state.breakCyclesMemo,
      state,
    );
  }
}

/**
 * Recursively redacts secrets across strings, arrays, plain/null-prototype
 * objects, Errors, Maps, Sets, and custom-stringifiable objects (such as URLs)
 * without mutating the input. Returns the original reference if nothing changed.
 */
export function redactValue(value: unknown): unknown {
  const state = createRedactTraversalState();
  return redactValueInternal(value, [], false, state).value;
}

/**
 * Redacts a key-value record while preserving its dictionary shape, or returns
 * the original record reference if nothing needed redaction.
 */
export function redactRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const ancestors: object[] = [record];
  const state = createRedactTraversalState();
  try {
    const result = redactObjectProperties(
      record,
      ancestors,
      0,
      false,
      false,
      state,
    );
    return result.changed ? result.value : record;
  } finally {
    evictBucket(state.normalBuckets, 0, state.normalMemo, state);
    evictBucket(state.breakCyclesBuckets, 0, state.breakCyclesMemo, state);
  }
}

function coerceRedactedErrorComponent(value: unknown): string {
  if (value == null) {
    return '';
  }
  if (typeof value === 'string') {
    return redact(value);
  }
  if (typeof value === 'object') {
    const sanitized = redactValue(value);
    if (typeof sanitized === 'string') {
      return sanitized;
    }
    try {
      const rendered = String(sanitized);
      if (rendered !== '[object Object]') {
        return redact(rendered);
      }
    } catch {
      // Null-prototype or non-stringifiable objects fall through to JSON.
    }
    try {
      const json = JSON.stringify(sanitized);
      return json !== undefined ? redact(json) : '[unprintable]';
    } catch {
      return '[unprintable]';
    }
  }
  return redact(String(value));
}

/**
 * Extracts and redacts human-readable error text from an unknown thrown value.
 */
export function redactErrorText(err: unknown): string {
  if (err == null) {
    return String(err);
  }
  if (typeof err === 'string') {
    return redact(err);
  }
  if (typeof err === 'object') {
    const errObj = err as {message?: unknown; toString?: unknown};
    let rawText: unknown;
    try {
      if (
        'message' in errObj &&
        errObj.message != null &&
        errObj.message !== ''
      ) {
        rawText = errObj.message;
      } else if (typeof errObj.toString === 'function') {
        rawText = (errObj as {toString(): unknown}).toString();
      } else {
        rawText = errObj;
      }
    } catch {
      rawText = errObj;
    }
    return coerceRedactedErrorComponent(rawText);
  }
  return redact(String(err));
}
