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

import * as fs from 'fs';
import * as path from 'path';
import * as util from 'util';

import {REDACTED_VALUE, isSensitiveKey, redact, redactValue} from '../yts_common';
import {getConfig} from './config';

/**
 * Overrides for console methods.
 */
export interface ConsoleOverrides {
  log?(text: string): void;
  error?(text: string): void;
  warn?(text: string): void;
  debug?(text: string): void;
}

/**
 * Minimal interface for JSPB protobuf messages with `toJsonValue()`.
 */
export interface ProtoMessage {
  toJsonValue(): unknown;
}

class Log {
  /**
   * When true, console messages may have styling (red, bold, etc).
   *
   * The following styles will also be applied by default:
   * - console.error will use red color
   * - console.debug will use dimmed color
   * - timestamps will use dimmed style
   *
   * When false, log.format function is a noop.
   */
  colors = false;

  limit = 2000;

  /**
   * When true, the logger will prepend all messages with a timestamp.
   */
  time = false;

  /**
   * Set to true when --verbose CLI argument is passed. In this case,
   * console.debug messages are printed to stdout.
   *
   * When false, console.debug calls are muted on stdout.
   */
  verboseStdout = false;

  /**
   * When set, the logger will output all verbose messages to the given text
   * file. This works even when verboseStdout is false.
   */
  verboseOutputFile?: string;

  /**
   * True when verbose logging is active (either via `--verbose` or
   * `--verbose-output`).
   */
  get verbose(): boolean {
    return Boolean(this.verboseStdout || this.verboseOutputFile);
  }

  /**
   * Path to output directory for logs and screenshots.
   */
  outputDir?: string;

  /**
   * Applies ANSI style format to the given string. Noop if log.colors was set
   * to false.
   */
  format(text: string, ...styles: Array<Style | undefined>) {
    if (log.colors) {
      for (const style of styles) {
        if (style) {
          const code = CODES[style];
          text = `\u001b[${code[0]}m${text}\u001b[${code[1]}m`;
        }
      }
    }
    return text;
  }

  /**
   * Indents every line of the provided string with the given indent value.
   */
  indent(text: string, indent: string) {
    return indent.concat(text.replace(/\n/g, '\n' + indent));
  }

  /**
   * Breaks the given string into lines of at most 78 characters.
   */
  wrap(text: string): string[] {
    return (
      text
        // Break long words at exactly 78 characters
        .replace(/([^\s]{78})/g, '$1\n')
        // Break long lines honoring whitespace
        .replace(/([^\n]{1,78})(\s|$)/g, '$1\n')
        .trim()
        .split('\n')
    );
  }

  now() {
    const now = new Date();
    const hh = pad(now.getHours(), 2);
    const mm = pad(now.getMinutes(), 2);
    const ss = pad(now.getSeconds(), 2);
    const ms = pad(now.getMilliseconds(), 3);
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  /**
   * Formats a JSPB protobuf message as a compact JSON array string for logging,
   * replacing `"null,"` array placeholders with `","`.
   */
  proto(p: ProtoMessage): string {
    return JSON.stringify(p.toJsonValue()).replaceAll('null,', ',');
  }

  enable(overrides?: ConsoleOverrides) {
    if (log.verboseOutputFile) {
      const dir = path.dirname(log.verboseOutputFile);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, {recursive: true});
      }
      fs.writeFileSync(log.verboseOutputFile, '');
    }
    listenConsole('log', undefined, overrides);
    listenConsole('error', 'red', overrides);
    listenConsole('warn', 'yellow', overrides);
    listenConsole('debug', 'dim', overrides);
  }

  disable() {
    resetConsole('log');
    resetConsole('error');
    resetConsole('warn');
    resetConsole('debug');
  }
}

const CODES: {[key: string]: [number, number]} = {
  'bold': [1, 22],
  'dim': [2, 22],
  'red': [31, 39],
  'green': [32, 39],
  'yellow': [33, 39],
  'magenta': [35, 39],
};

type Style = keyof typeof CODES;

/**
 * Console log config and helper functions.
 */
export const log = new Log();

function pad(x: number, maxLength: number) {
  return x.toString().padStart(maxLength, '0');
}

/**
 * One of the console log methods that the logger supports.
 */
export type ConsoleMethod = 'log' | 'error' | 'warn' | 'debug';

const originals: Partial<Console> = {};

function isProtoMessage(arg: unknown): arg is ProtoMessage {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    typeof (arg as ProtoMessage).toJsonValue === 'function'
  );
}

function listenConsole(
  method: ConsoleMethod,
  style?: Style,
  overrides?: ConsoleOverrides,
) {
  // tslint:disable-next-line:no-dict-access-on-struct-type
  const original = console[method];

  originals[method] = original;

  // tslint:disable-next-line:no-dict-access-on-struct-type
  console[method] = function (...args: unknown[]) {
    if (method === 'debug' && !log.verbose) {
      return;
    }
    const rawArgs = new Array<unknown>(args.length);
    for (let i = 0; i < args.length; i++) {
      let arg = args[i];
      if (isProtoMessage(arg)) {
        arg = log.proto(arg);
      }
      if (typeof arg === 'string') {
        const filtered = applyRegex(arg);
        if (filtered === undefined) return;
        arg = filtered;
      }
      rawArgs[i] = arg;
    }

    // Redact split arguments and string/Error text before adding ANSI color
    // codes or timestamps so escape sequences never interfere with pattern
    // matching at the start of a message.
    redactSplitArgs(rawArgs);

    const parts = new Array<unknown>(rawArgs.length);
    for (let i = 0; i < rawArgs.length; i++) {
      const arg = rawArgs[i];
      if (typeof arg === 'string') {
        let s = redact(arg);
        if (s.length > log.limit) {
          s = s.substring(0, log.limit) + '... (truncated)';
        }
        parts[i] = log.format(s, style);
      } else if (arg instanceof Error) {
        const sanitizedError = redactValue(arg) as Error;
        const header = redact(String(sanitizedError));
        const rawStack =
          typeof sanitizedError.stack === 'string'
            ? redact(sanitizedError.stack)
            : '';
        const redactedMessage =
          typeof sanitizedError.message === 'string'
            ? redact(sanitizedError.message)
            : '';
        let firstLine: string;
        let stackBody: string;
        if (
          rawStack &&
          (!redactedMessage || rawStack.indexOf(redactedMessage) >= 0)
        ) {
          const br = rawStack.indexOf('\n');
          firstLine = br >= 0 ? rawStack.substring(0, br) : rawStack;
          stackBody = br >= 0 ? rawStack.substring(br + 1) : '';
        } else {
          firstLine = header;
          stackBody = rawStack;
        }
        let message = log.format(firstLine, style);
        if (log.verbose) {
          if (stackBody) {
            message += '\n' + log.format(stackBody, style, 'dim');
          }
          const extra = getErrorExtraProperties(sanitizedError);
          if (extra !== undefined) {
            message +=
              '\n' + log.format(redact(safeInspect(extra)), style, 'dim');
          }
        }
        parts[i] = message;
      } else {
        parts[i] = arg;
      }
    }

    if (log.time) {
      const time = log.format(log.now(), 'dim');
      parts.unshift(time);
    }

    interface CachedObjectLog {
      changed: boolean;
      inspected: string;
      stdoutValue: unknown;
    }
    const objectCache: Array<CachedObjectLog | undefined> = [];
    const getSanitizedObject = (
      index: number,
      part: object,
    ): CachedObjectLog => {
      let cached = objectCache[index];
      if (!cached) {
        const sanitized = redactValue(part);
        if (typeof sanitized === 'string') {
          cached = {
            changed: true,
            inspected: sanitized,
            stdoutValue: log.format(sanitized, style),
          };
        } else {
          const rawInspected = safeInspect(sanitized);
          const inspected = redact(rawInspected);
          const changed = sanitized !== part || inspected !== rawInspected;
          cached = {
            changed,
            inspected,
            stdoutValue: changed ? inspected : part,
          };
        }
        objectCache[index] = cached;
      }
      return cached;
    };

    if (method !== 'debug' || log.verboseStdout) {
      const stdoutParts = parts.map((part, i) => {
        if (typeof part === 'object' && part !== null) {
          return getSanitizedObject(i, part).stdoutValue;
        }
        return part;
      });
      // tslint:disable-next-line:no-dict-access-on-struct-type
      const func = overrides?.[method] ?? original;
      func.apply(this, stdoutParts);
    }
    if (log.verboseOutputFile) {
      // strip color markers when writing to text file
      const partOffset = log.time ? 1 : 0;
      let hasErrorArg = false;
      for (let i = 0; i < rawArgs.length; i++) {
        if (rawArgs[i] instanceof Error) {
          hasErrorArg = true;
          break;
        }
      }
      const renderedParts = parts.map((part, i) => {
        if (typeof part === 'object' && part !== null) {
          return getSanitizedObject(i, part).inspected;
        }
        const str = String(part);
        return log.colors ? stripAnsi(str) : str;
      });
      let sanitizedLine: string;
      if (hasErrorArg) {
        const finalParts: string[] = [];
        let pendingTextParts: string[] = [];
        for (let i = 0; i < renderedParts.length; i++) {
          const rawIdx = i - partOffset;
          const isErrorPart = rawIdx >= 0 && rawArgs[rawIdx] instanceof Error;
          if (isErrorPart) {
            if (pendingTextParts.length > 0) {
              const seg = pendingTextParts.join(' ');
              finalParts.push(
                pendingTextParts.length === 1 && !log.colors
                  ? seg
                  : redact(seg),
              );
              pendingTextParts = [];
            }
            finalParts.push(renderedParts[i]);
          } else {
            pendingTextParts.push(renderedParts[i]);
          }
        }
        if (pendingTextParts.length > 0) {
          const seg = pendingTextParts.join(' ');
          finalParts.push(
            pendingTextParts.length === 1 && !log.colors ? seg : redact(seg),
          );
        }
        sanitizedLine = finalParts.join(' ');
      } else {
        const line = renderedParts.join(' ');
        const singleAlreadyRedacted =
          parts.length === 1 &&
          ((typeof parts[0] === 'string' &&
            (!log.colors || parts[0] === line)) ||
            (typeof parts[0] === 'object' && parts[0] !== null));
        sanitizedLine = singleAlreadyRedacted ? line : redact(line);
      }
      fs.appendFileSync(log.verboseOutputFile, sanitizedLine + '\n');
    }
  };
}

function resetConsole(method: ConsoleMethod) {
  const original = originals[method];
  if (original) {
    // tslint:disable-next-line:no-dict-access-on-struct-type
    console[method] = original;
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

const KNOWN_SPLIT_AUTH_SCHEME_RE =
  /^(?:bearer|basic|token|oauth|oauth2|digest|negotiate|ntlm|apikey|api-key|aws4-[a-z0-9-]+|sapisid[0-9a-z]*hash)$/i;
const EMPTY_SPLIT_VALUE_RE = /^(?:null|undefined)$/i;
const SINGLE_SHORT_FLAG_RE = /^-[a-z]$/i;
const BARE_FLAG_OR_EQ_RE = /(?:^|[\s(\[])--([a-z0-9_-]+)[ \t]*=?[ \t]*$/i;
const TRAILING_SENSITIVE_EQ_RE =
  /(?:^|[^a-z0-9_%-])([a-z0-9_-]+)[ \t]*(?:=|%(?:25)*3d)[ \t]*$/i;
const BARE_KEY_TOKEN_RE = /(?:^|[\s(\[?&])(--)?([a-z0-9_-]+)[ \t]*$/i;
const BARE_AUTH_HEADER_RE = /(?:^|[\s(\[])authorization[ \t]*:[ \t]*$/i;

function safeInspect(value: unknown): string {
  try {
    return util.inspect(value);
  } catch {
    return '[Uninspectable Object]';
  }
}

function getErrorExtraProperties(err: Error): Record<string, unknown> | undefined {
  let ownKeys: string[];
  try {
    ownKeys = Object.keys(err);
  } catch {
    ownKeys = [];
  }
  const extra: Record<string, unknown> = {};
  let hasAny = false;
  try {
    if ('cause' in err) {
      const causeVal = (err as {cause?: unknown}).cause;
      if (causeVal !== undefined) {
        extra['cause'] = causeVal;
        hasAny = true;
      }
    }
  } catch {
    // Ignore getters that throw when inspecting cause.
  }
  try {
    if ('errors' in err) {
      const errorsVal = (err as {errors?: unknown}).errors;
      if (Array.isArray(errorsVal)) {
        extra['errors'] = errorsVal;
        hasAny = true;
      }
    }
  } catch {
    // Ignore getters that throw when inspecting AggregateError children.
  }
  const errRecord = err as unknown as Record<string, unknown>;
  for (let i = 0; i < ownKeys.length; i++) {
    const key = ownKeys[i];
    try {
      extra[key] = errRecord[key];
      hasAny = true;
    } catch {
      // Ignore properties whose getters throw during verbose error inspection.
    }
  }
  return hasAny ? extra : undefined;
}

function isNonEmptyArg(value: unknown): boolean {
  return value != null && value !== '';
}

function getSplitArgText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return stripAnsi(value);
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return undefined;
}

function isSplitCredentialCandidate(
  value: unknown,
  allowLeadingDoubleDash: boolean,
): boolean {
  if (!isNonEmptyArg(value) || value instanceof Error) {
    return false;
  }
  if (typeof value === 'string') {
    const trimmed = stripAnsi(value).trim();
    return (
      trimmed !== '' &&
      !EMPTY_SPLIT_VALUE_RE.test(trimmed) &&
      (allowLeadingDoubleDash || !trimmed.startsWith('--'))
    );
  }
  return true;
}

function normalizeSensitiveKeyName(rawKey: string): string {
  return rawKey.toLowerCase().replace(/[-_]/g, '');
}

function redactSplitArgs(rawArgs: unknown[]): void {
  for (let i = 0; i < rawArgs.length; i++) {
    const current = rawArgs[i];
    if (typeof current !== 'string') {
      continue;
    }
    const plainCurrent = stripAnsi(current);
    const nextStartsDelim =
      i + 1 < rawArgs.length &&
      typeof rawArgs[i + 1] === 'string' &&
      /^[=:]/.test(stripAnsi(rawArgs[i + 1] as string).trimStart());
    if (
      !plainCurrent.includes('--') &&
      !plainCurrent.includes(':') &&
      !plainCurrent.includes('=') &&
      !/%(?:25)*3d[ \t]*$/i.test(plainCurrent) &&
      !nextStartsDelim
    ) {
      continue;
    }

    const flagOrEqMatch = BARE_FLAG_OR_EQ_RE.exec(plainCurrent);
    const trailingEqMatch =
      !flagOrEqMatch ? TRAILING_SENSITIVE_EQ_RE.exec(plainCurrent) : null;
    const keyBeforeDelimMatch =
      !flagOrEqMatch && !trailingEqMatch && nextStartsDelim
        ? BARE_KEY_TOKEN_RE.exec(plainCurrent)
        : null;
    let bareSensitiveKey: string | undefined;
    let hasDoubleDash = false;
    let hasEquals = false;
    if (flagOrEqMatch && isSensitiveKey(flagOrEqMatch[1])) {
      bareSensitiveKey = normalizeSensitiveKeyName(flagOrEqMatch[1]);
      hasDoubleDash = true;
      hasEquals = flagOrEqMatch[0].includes('=');
    } else if (trailingEqMatch && isSensitiveKey(trailingEqMatch[1])) {
      bareSensitiveKey = normalizeSensitiveKeyName(trailingEqMatch[1]);
      hasEquals = true;
    } else if (keyBeforeDelimMatch && isSensitiveKey(keyBeforeDelimMatch[2])) {
      bareSensitiveKey = normalizeSensitiveKeyName(keyBeforeDelimMatch[2]);
      hasDoubleDash = Boolean(keyBeforeDelimMatch[1]);
    }
    const isBareAuthHeader = BARE_AUTH_HEADER_RE.test(plainCurrent);

    if (
      i + 3 < rawArgs.length &&
      typeof rawArgs[i + 1] === 'string' &&
      typeof rawArgs[i + 2] === 'string'
    ) {
      const plainMid = stripAnsi(rawArgs[i + 1] as string).trim();
      const isSplitAuthAssign =
        bareSensitiveKey === 'authorization' &&
        !hasEquals &&
        (plainMid === '=' || (!hasDoubleDash && plainMid === ':'));
      if (
        isSplitAuthAssign &&
        isSplitCredentialCandidate(rawArgs[i + 3], true)
      ) {
        const plainScheme = stripAnsi(rawArgs[i + 2] as string).trim();
        if (KNOWN_SPLIT_AUTH_SCHEME_RE.test(plainScheme)) {
          rawArgs[i + 3] = REDACTED_VALUE;
          i += 3;
          continue;
        }
        if (
          /^[a-z][a-z0-9._-]*$/i.test(plainScheme) &&
          !EMPTY_SPLIT_VALUE_RE.test(plainScheme)
        ) {
          rawArgs[i + 2] = REDACTED_VALUE;
          rawArgs[i + 3] = REDACTED_VALUE;
          i += 3;
          continue;
        }
      }
    }

    if (
      i + 2 < rawArgs.length &&
      isNonEmptyArg(rawArgs[i + 2]) &&
      !(rawArgs[i + 2] instanceof Error)
    ) {
      const mid = rawArgs[i + 1];
      if (typeof mid === 'string') {
        const plainMid = stripAnsi(mid).trim();
        if (
          bareSensitiveKey &&
          !hasEquals &&
          (plainMid === '=' || (!hasDoubleDash && plainMid === ':'))
        ) {
          if (
            bareSensitiveKey === 'authorization' &&
            typeof rawArgs[i + 2] === 'string'
          ) {
            const plainCred = stripAnsi(rawArgs[i + 2] as string).trim();
            const redactedHeader = redact(`Authorization: ${plainCred}`);
            if (redactedHeader !== `Authorization: ${plainCred}`) {
              rawArgs[i + 2] = redactedHeader.slice('Authorization: '.length);
              i += 2;
              continue;
            }
          } else if (isSplitCredentialCandidate(rawArgs[i + 2], true)) {
            rawArgs[i + 2] = REDACTED_VALUE;
            i += 2;
            continue;
          }
        }
        if (
          (isBareAuthHeader || bareSensitiveKey === 'authorization') &&
          plainMid
        ) {
          const midHasLeadingSep =
            !hasEquals &&
            !isBareAuthHeader &&
            (plainMid.startsWith('=') ||
              (!hasDoubleDash && plainMid.startsWith(':')));
          const leadingSepChar = midHasLeadingSep ? plainMid.charAt(0) : '';
          const schemeCandidate = (
            midHasLeadingSep ? plainMid.slice(1) : plainMid
          ).trim();
          if (
            schemeCandidate &&
            !EMPTY_SPLIT_VALUE_RE.test(schemeCandidate) &&
            isSplitCredentialCandidate(
              rawArgs[i + 2],
              isBareAuthHeader || hasEquals || midHasLeadingSep,
            )
          ) {
            if (KNOWN_SPLIT_AUTH_SCHEME_RE.test(schemeCandidate)) {
              rawArgs[i + 2] = REDACTED_VALUE;
              i += 2;
              continue;
            }
            if (/^[a-z][a-z0-9._-]*$/i.test(schemeCandidate)) {
              rawArgs[i + 1] = midHasLeadingSep
                ? leadingSepChar + REDACTED_VALUE
                : REDACTED_VALUE;
              rawArgs[i + 2] = REDACTED_VALUE;
              i += 2;
              continue;
            }
          }
        }
      }
    }

    if (i + 1 < rawArgs.length && isNonEmptyArg(rawArgs[i + 1])) {
      const next = rawArgs[i + 1];
      if (next instanceof Error) {
        continue;
      }
      if (bareSensitiveKey || isBareAuthHeader) {
        if (typeof next === 'string') {
          const plainNext = stripAnsi(next).trim();
          const allowSingleHyphenToken = !(
            plainNext.startsWith('--') || SINGLE_SHORT_FLAG_RE.test(plainNext)
          );
          if (
            plainNext &&
            (!isBareAuthHeader || !EMPTY_SPLIT_VALUE_RE.test(plainNext)) &&
            (isBareAuthHeader || hasEquals || allowSingleHyphenToken)
          ) {
            if (
              !hasEquals &&
              !isBareAuthHeader &&
              (plainNext.startsWith('=') ||
                (!hasDoubleDash && plainNext.startsWith(':')))
            ) {
              const sep = plainNext.charAt(0);
              const afterSep = plainNext.slice(1).trim();
              if (afterSep && !EMPTY_SPLIT_VALUE_RE.test(afterSep)) {
                if (bareSensitiveKey === 'authorization' && sep === ':') {
                  const redactedAuth = redact(`Authorization: ${afterSep}`);
                  if (redactedAuth !== `Authorization: ${afterSep}`) {
                    rawArgs[i + 1] =
                      ': ' + redactedAuth.slice('Authorization: '.length);
                    i += 1;
                  }
                } else {
                  rawArgs[i + 1] =
                    sep + (sep === ':' && plainNext.charAt(1) === ' ' ? ' ' : '') +
                    REDACTED_VALUE;
                  i += 1;
                }
              }
            } else if (
              bareSensitiveKey === 'authorization' &&
              hasEquals &&
              hasDoubleDash === false
            ) {
              if (!EMPTY_SPLIT_VALUE_RE.test(plainNext)) {
                const redactedAuth = redact(`Authorization: ${plainNext}`);
                rawArgs[i + 1] =
                  redactedAuth !== `Authorization: ${plainNext}`
                    ? redactedAuth.slice('Authorization: '.length)
                    : REDACTED_VALUE;
                i += 1;
              }
            } else {
              rawArgs[i + 1] = REDACTED_VALUE;
              i += 1;
            }
          }
        } else {
          rawArgs[i + 1] = REDACTED_VALUE;
          i += 1;
        }
        continue;
      }

      const redactedCurrent = redact(plainCurrent);
      const plainNext = getSplitArgText(next);
      if (plainNext) {
        const redactedNext = redact(plainNext);
        const combinedFromPlain = `${plainCurrent} ${plainNext}`;
        const expectedSeparate = `${redactedCurrent} ${redactedNext}`;
        const trimmedPlainCurrent = plainCurrent.trimEnd();
        const endsWithEq =
          trimmedPlainCurrent.endsWith('=') ||
          /%(?:25)*3d$/i.test(trimmedPlainCurrent);
        const tightCombined = endsWithEq
          ? `${trimmedPlainCurrent}${plainNext.trimStart()}`
          : undefined;
        const expectedTight = endsWithEq
          ? `${redactedCurrent.trimEnd()}${redactedNext.trimStart()}`
          : undefined;
        if (
          redact(combinedFromPlain) !== expectedSeparate ||
          (tightCombined !== undefined && redact(tightCombined) !== expectedTight)
        ) {
          rawArgs[i + 1] = REDACTED_VALUE;
          i += 1;
        }
      } else {
        const trimmedPlain = plainCurrent.trimEnd();
        const trimmedRedacted = redactedCurrent.trimEnd();
        const probeSpace = `${plainCurrent} placeholder_token_123`;
        const expectedSpace = `${redactedCurrent} placeholder_token_123`;
        const endsWithEq =
          trimmedPlain.endsWith('=') || /%(?:25)*3d$/i.test(trimmedPlain);
        const probeTight = endsWithEq
          ? `${trimmedPlain}placeholder_token_123`
          : undefined;
        const expectedTight = endsWithEq
          ? `${trimmedRedacted}placeholder_token_123`
          : undefined;
        if (
          redact(probeSpace) !== expectedSpace ||
          (probeTight !== undefined && redact(probeTight) !== expectedTight)
        ) {
          rawArgs[i + 1] = REDACTED_VALUE;
          i += 1;
        }
      }
    }
  }
}

function applyRegex(text: string) {
  const regexs = getConfig()?.devConfig?.logRegexFilters ?? [];
  for (const regex of regexs) {
    const match = text.match(regex.find);
    if (match) {
      if (!regex.replace) {
        return undefined;
      }
      text = text.replace(match[0], regex.replace);
      if (text.length === 0) {
        return undefined;
      }
    }
  }
  return text;
}
