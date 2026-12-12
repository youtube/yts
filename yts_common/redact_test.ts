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

import 'jasmine';

import {getGlobal} from './global';
import {
  REDACTED_VALUE,
  SENSITIVE_KEYS,
  isSensitiveKey,
  redact,
  redactErrorText,
  redactKeyValue,
  redactRecord,
  redactValue,
} from './redact';

describe('redact', () => {
  it('redacts sensitive query params in URLs and log lines', () => {
    const input =
      'launching script with scriptModule: undefined, app: YouTube, ' +
      'agentUrl: https://www.youtube.com/tv?automationRoutine=yts' +
      '&wr_code=fakecode12&access_token=faketoken12&testModule=example_module';
    expect(redact(input)).toBe(
      'launching script with scriptModule: undefined, app: YouTube, ' +
        'agentUrl: https://www.youtube.com/tv?automationRoutine=yts' +
        `&wr_code=${REDACTED_VALUE}&access_token=${REDACTED_VALUE}&testModule=example_module`,
    );
    expect(redact('refresh_token=1%2F%2F0gABC&wrCode=camel123')).toBe(
      `refresh_token=${REDACTED_VALUE}&wrCode=${REDACTED_VALUE}`,
    );
  });

  it('redacts percent-encoded and double-encoded params in HTTP bodies', () => {
    const singleEncoded =
      '  Body: loader=yts&redirect=https%3A%2F%2Fwww.youtube.com%2Ftv' +
      '%3FautomationRoutine%3Dyts%26wr_code%3Dfakecode12%26foo%3Dbar';
    expect(redact(singleEncoded)).toBe(
      '  Body: loader=yts&redirect=https%3A%2F%2Fwww.youtube.com%2Ftv' +
        `%3FautomationRoutine%3Dyts%26wr_code%3D${REDACTED_VALUE}%26foo%3Dbar`,
    );

    const doubleEncoded =
      'url=https%253A%252F%252Fwww.youtube.com%252Ftv' +
      '%253Fwr_code%253Dsecret99%2526a%253Db';
    expect(redact(doubleEncoded)).toBe(
      'url=https%253A%252F%252Fwww.youtube.com%252Ftv' +
        `%253Fwr_code%253D${REDACTED_VALUE}%2526a%253Db`,
    );
  });

  it('preserves delimiters, ANSI codes, XML encoding, and Cobalt escapes', () => {
    expect(redact('?wr_code=abc123&other=1.')).toBe(
      `?wr_code=${REDACTED_VALUE}&other=1.`,
    );
    expect(
      redact('See (https://www.youtube.com/tv?wr_code=abc123).'),
    ).toBe(`See (https://www.youtube.com/tv?wr_code=${REDACTED_VALUE}).`);
    expect(redact('\u001b[31mwr_code=abc123\u001b[39m')).toBe(
      `\u001b[31mwr_code=${REDACTED_VALUE}\u001b[39m`,
    );
    expect(
      redact(
        '<failure message="https://youtube.com/tv?wr_code=abc123&x=1" />',
      ),
    ).toBe(
      `<failure message="https://youtube.com/tv?wr_code=${REDACTED_VALUE}&x=1" />`,
    );
    expect(
      redact(
        'launching \\--url=https://www.youtube.com/tv?wr_code=abc123\\&foo=1',
      ),
    ).toBe(
      `launching \\--url=https://www.youtube.com/tv?wr_code=${REDACTED_VALUE}\\&foo=1`,
    );
    expect(
      redact('    at run (https://www.youtube.com/tv?wr_code=abc123:42:7)'),
    ).toBe(
      `    at run (https://www.youtube.com/tv?wr_code=${REDACTED_VALUE}:42:7)`,
    );
  });

  it('redacts plain and quoted sensitive CLI flags without crossing newlines', () => {
    expect(redact('yts test --wr_code secret123 --verbose')).toBe(
      `yts test --wr_code ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --wr_code=secret123 --verbose')).toBe(
      `yts test --wr_code=${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --wr_code="secret123" --verbose')).toBe(
      `yts test --wr_code="${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('yts test --wr_code "secret123" --verbose')).toBe(
      `yts test --wr_code "${REDACTED_VALUE}" --verbose`,
    );
    expect(redact("yts test --wr_code 'secret123' --verbose")).toBe(
      `yts test --wr_code '${REDACTED_VALUE}' --verbose`,
    );
    expect(redact('yts test --wr_code=\\"secret123\\" --verbose')).toBe(
      `yts test --wr_code=\\"${REDACTED_VALUE}\\" --verbose`,
    );
    expect(redact('yts test --authorization="Bearer faketoken123"')).toBe(
      `yts test --authorization="${REDACTED_VALUE}"`,
    );
    expect(redact('yts test "--authorization=Bearer faketoken123"')).toBe(
      `yts test "--authorization=Bearer ${REDACTED_VALUE}"`,
    );
    expect(redact('yts test --authorization=Bearer faketoken123')).toBe(
      `yts test --authorization=Bearer ${REDACTED_VALUE}`,
    );
    expect(redact('yts test --access-token sec%20ret --verbose')).toBe(
      `yts test --access-token ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --wr_code=sec%20ret --verbose')).toBe(
      `yts test --wr_code=${REDACTED_VALUE} --verbose`,
    );
    expect(
      redact('yts test --flags key1=v1,wr_code=secret123,key2=v2'),
    ).toBe(`yts test --flags key1=v1,wr_code=${REDACTED_VALUE},key2=v2`);
    expect(redact('yts test --wr_code --verbose')).toBe(
      'yts test --wr_code --verbose',
    );
    expect(redact('--wr_code\nNext line')).toBe('--wr_code\nNext line');
  });

  it('redacts JSON objects, unquoted object literals, headers, and JSPB entries', () => {
    expect(
      redact(
        '{"wr_code":"secret123","refresh_token":"rt1","client_secret":"cs1","other":"ok"}',
      ),
    ).toBe(
      `{"wr_code":"${REDACTED_VALUE}","refresh_token":"${REDACTED_VALUE}",` +
        `"client_secret":"${REDACTED_VALUE}","other":"ok"}`,
    );
    expect(
      redact('{\\"wr_code\\":\\"secret123\\",\\"other\\":\\"ok\\"}'),
    ).toBe(`{\\"wr_code\\":\\"${REDACTED_VALUE}\\",\\"other\\":\\"ok\\"}`);
    expect(redact("{ wr_code: 'secret123', other: 'ok' }")).toBe(
      `{ wr_code: '${REDACTED_VALUE}', other: 'ok' }`,
    );
    expect(redact("Map(1) { 'wr_code' => 'secret123' }")).toBe(
      `Map(1) { 'wr_code' => '${REDACTED_VALUE}' }`,
    );
    expect(redact('{"wr_code":"ab\'cd","accessToken":"at\\"1"}')).toBe(
      `{"wr_code":"${REDACTED_VALUE}","accessToken":"${REDACTED_VALUE}"}`,
    );
    expect(
      redact("curl -H 'Authorization: Bearer faketoken.123' https://example.com"),
    ).toBe(
      `curl -H 'Authorization: Bearer ${REDACTED_VALUE}' https://example.com`,
    );
    expect(redact('Authorization: Basic ZmFrZTp0b2tlbg==.')).toBe(
      `Authorization: Basic ${REDACTED_VALUE}.`,
    );
    expect(redact('Authorization: Token faketoken456')).toBe(
      `Authorization: Token ${REDACTED_VALUE}`,
    );
    expect(redact('[,,[["wr_code","secret123"],["other","ok"]]]')).toBe(
      `[,,[["wr_code","${REDACTED_VALUE}"],["other","ok"]]]`,
    );
  });

  it('handles empty values, case-insensitivity, multiple occurrences, and idempotency', () => {
    expect(redact('?WR_CODE=UpperCase1')).toBe(
      `?WR_CODE=${REDACTED_VALUE}`,
    );
    expect(redact('?wr_code=&other=1')).toBe('?wr_code=&other=1');
    expect(redact('{"wr_code":""}')).toBe('{"wr_code":""}');

    const multi =
      'wr_code=one and Authorization: Bearer faketoken123 and https://youtube.com/tv?wr_code=two';
    const once = redact(multi);
    expect(once).toBe(
      `wr_code=${REDACTED_VALUE} and Authorization: Bearer ${REDACTED_VALUE} ` +
        `and https://youtube.com/tv?wr_code=${REDACTED_VALUE}`,
    );
    expect(redact(once)).toBe(once);
  });

  it('does not modify lookalike identifiers or unrelated strings', () => {
    expect(
      redact(
        'foo_wr_code=keepme&foo-wr_code=keepme&has_wr_code_param=1&authorizations=ok',
      ),
    ).toBe(
      'foo_wr_code=keepme&foo-wr_code=keepme&has_wr_code_param=1&authorizations=ok',
    );
    expect(redact("{ foo_wr_code: 'keep', foo-wr_code: 'keep' }")).toBe(
      "{ foo_wr_code: 'keep', foo-wr_code: 'keep' }",
    );
    expect(redact('normal log message')).toBe('normal log message');
    expect(redact('')).toBe('');
  });

  it('identifies sensitive keys and redacts key-value pairs', () => {
    for (const key of SENSITIVE_KEYS) {
      expect(isSensitiveKey(key)).toBeTrue();
    }
    expect(isSensitiveKey('WR_CODE')).toBeTrue();
    expect(isSensitiveKey('Access-Token')).toBeTrue();
    expect(isSensitiveKey('wrCode')).toBeTrue();
    expect(isSensitiveKey('Authorization')).toBeTrue();
    expect(isSensitiveKey('url')).toBeFalse();
    expect(isSensitiveKey('')).toBeFalse();

    expect(redactKeyValue('wr_code', 'secret123')).toBe(REDACTED_VALUE);
    expect(redactKeyValue('Authorization', 'Bearer token123')).toBe(
      REDACTED_VALUE,
    );
    expect(redactKeyValue('access-token', '')).toBe('');
    expect(
      redactKeyValue('url', 'https://youtube.com/tv?wr_code=secret123&a=1'),
    ).toBe(`https://youtube.com/tv?wr_code=${REDACTED_VALUE}&a=1`);
  });

  it('redacts arbitrary Authorization schemes across headers, flags, and params', () => {
    expect(redact('Authorization: OAuth ya29.secret_tok')).toBe(
      `Authorization: OAuth ${REDACTED_VALUE}`,
    );
    expect(redact('Authorization: SAPISIDHASH 1700000000_hash')).toBe(
      `Authorization: SAPISIDHASH ${REDACTED_VALUE}`,
    );
    expect(
      redact(
        'Authorization: SAPISIDHASH 1700_a SAPISID1PHASH 1700_b SAPISID3PHASH 1700_c',
      ),
    ).toBe(`Authorization: SAPISIDHASH ${REDACTED_VALUE}`);
    expect(
      redact(
        'Authorization: Digest username="user", realm="tv", response="secret_md5"',
      ),
    ).toBe(`Authorization: Digest ${REDACTED_VALUE}`);
    expect(redact('Authorization: CustomScheme super_secret_cred')).toBe(
      `Authorization: ${REDACTED_VALUE}`,
    );
    expect(redact('Authorization: raw_token_value failed')).toBe(
      `Authorization: ${REDACTED_VALUE} failed`,
    );

    expect(redact('yts test --authorization=SAPISIDHASH 1700_hash --verbose')).toBe(
      `yts test --authorization=SAPISIDHASH ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --authorization OAuth ya29.secret --verbose')).toBe(
      `yts test --authorization OAuth ${REDACTED_VALUE} --verbose`,
    );
    expect(
      redact('yts test --authorization CustomScheme secret123 --verbose'),
    ).toBe(`yts test --authorization ${REDACTED_VALUE} --verbose`);
    expect(redact('yts test "--authorization=OAuth ya29.secret"')).toBe(
      `yts test "--authorization=OAuth ${REDACTED_VALUE}"`,
    );
    expect(redact('yts test "--authorization=CustomScheme secret123"')).toBe(
      `yts test "--authorization=${REDACTED_VALUE}"`,
    );
    expect(
      redact('?authorization=OAuth%20ya29.secret&b=1'),
    ).toBe(`?authorization=OAuth%20${REDACTED_VALUE}&b=1`);
    expect(
      redact('?authorization=CustomScheme%20secret123&b=1'),
    ).toBe(`?authorization=${REDACTED_VALUE}&b=1`);
  });

  it('redacts hyphen-prefixed equals flags, colons, ANSI prefixes, opposite quotes, and escapes', () => {
    expect(redact('yts test --access_token=-abc_123 --verbose')).toBe(
      `yts test --access_token=${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test "--wr_code=-abc_123" --verbose')).toBe(
      `yts test "--wr_code=${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('yts test --wr_code=abc:def:ghi --verbose')).toBe(
      `yts test --wr_code=${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --wr_code foo:bar --verbose')).toBe(
      `yts test --wr_code ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('https://youtube.com/tv?wr_code=abc:def&x=1')).toBe(
      `https://youtube.com/tv?wr_code=${REDACTED_VALUE}&x=1`,
    );
    expect(redact('yts test --wr_code="ab\'cd" --verbose')).toBe(
      `yts test --wr_code="${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('yts test --wr_code=\'ab"cd\' --verbose')).toBe(
      `yts test --wr_code='${REDACTED_VALUE}' --verbose`,
    );
    expect(redact('yts test --wr_code="ab\\"cd\\\\ef" --verbose')).toBe(
      `yts test --wr_code="${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('yts test --wr_code=\\"ab\'cd\\" --verbose')).toBe(
      `yts test --wr_code=\\"${REDACTED_VALUE}\\" --verbose`,
    );
    expect(redact('yts test "--wr_code=ab\'cd" --verbose')).toBe(
      `yts test "--wr_code=${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('yts test \'--wr_code=ab"cd\' --verbose')).toBe(
      `yts test '--wr_code=${REDACTED_VALUE}' --verbose`,
    );
    expect(redact('[["wr_code","ab\'cd"],["other","ok"]]')).toBe(
      `[["wr_code","${REDACTED_VALUE}"],["other","ok"]]`,
    );
    expect(redact("[['wr_code','ab\"cd'],['other','ok']]")).toBe(
      `[['wr_code','${REDACTED_VALUE}'],['other','ok']]`,
    );
    expect(redact('[["wr_code","ab\\"cd"],["other","ok"]]')).toBe(
      `[["wr_code","${REDACTED_VALUE}"],["other","ok"]]`,
    );
    expect(redact('[\\"wr_code\\",\\"ab\'cd\\"]')).toBe(
      `[\\"wr_code\\",\\"${REDACTED_VALUE}\\"]`,
    );
    expect(redact(JSON.stringify(JSON.stringify({'wr_code': 'ab\\cd'})))).toBe(
      JSON.stringify(`{"wr_code":"${REDACTED_VALUE}"}`),
    );
    expect(redact(JSON.stringify(JSON.stringify({'wr_code': 'abc\\'})))).toBe(
      JSON.stringify(`{"wr_code":"${REDACTED_VALUE}"}`),
    );
    expect(redact('yts test --wr_code=\\"ab\\\\cd\\" --verbose')).toBe(
      `yts test --wr_code=\\"${REDACTED_VALUE}\\" --verbose`,
    );
    expect(redact('[["wr_code","ab\\\\cd"],["other","ok"]]')).toBe(
      `[["wr_code","${REDACTED_VALUE}"],["other","ok"]]`,
    );
    expect(redact('Authorization: CustomScheme at-12345secret')).toBe(
      `Authorization: ${REDACTED_VALUE}`,
    );
    expect(redact('Authorization: CustomScheme in.secret123')).toBe(
      `Authorization: ${REDACTED_VALUE}`,
    );
    expect(redact('Authorization: CustomScheme to/secret123')).toBe(
      `Authorization: ${REDACTED_VALUE}`,
    );
    expect(redact('Authorization: Basic ZmFrZTp0b2tlbg==, status=200')).toBe(
      `Authorization: Basic ${REDACTED_VALUE}, status=200`,
    );
    expect(redact('yts test "--wr_code=bearer foo" --verbose')).toBe(
      `yts test "--wr_code=${REDACTED_VALUE}" --verbose`,
    );
    expect(redact('\u001b[31m--wr_code=secret123\u001b[39m')).toBe(
      `\u001b[31m--wr_code=${REDACTED_VALUE}\u001b[39m`,
    );
    expect(redact('\u001b[33mAuthorization: OAuth tok123\u001b[39m')).toBe(
      `\u001b[33mAuthorization: OAuth ${REDACTED_VALUE}\u001b[39m`,
    );
  });

  it('recursively redacts structured objects, arrays, null-proto objects, URLs, Errors, and cycles', () => {
    const input = {
      'wr_code': 12345,
      'nested': {
        'accessToken': ['tok1', 'tok2'],
        'urls': ['https://youtube.com/tv?refresh_token=rt1'],
      },
      'safe': 'keep',
    };
    expect(redactValue(input)).toEqual({
      'wr_code': REDACTED_VALUE,
      'nested': {
        'accessToken': REDACTED_VALUE,
        'urls': [`https://youtube.com/tv?refresh_token=${REDACTED_VALUE}`],
      },
      'safe': 'keep',
    });
    expect(input['wr_code']).toBe(12345);

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto['wr_code'] = 'secret';
    expect(redactValue(nullProto)).toEqual({'wr_code': REDACTED_VALUE});

    const url = new URL('https://youtube.com/tv?wr_code=urlSec1');
    expect(redactValue(url)).toBe(
      `https://youtube.com/tv?wr_code=${REDACTED_VALUE}`,
    );

    const cyclic: Record<string, unknown> = {'wr_code': 'sec'};
    cyclic['self'] = cyclic;
    expect(redactValue(cyclic)).toEqual({
      'wr_code': REDACTED_VALUE,
      'self': '[Circular]',
    });

    const nestedCyclic: Record<string, unknown> = {'wr_code': 'sec'};
    nestedCyclic['child'] = {'safe': 1, 'parent': nestedCyclic};
    expect(redactValue(nestedCyclic)).toEqual({
      'wr_code': REDACTED_VALUE,
      'child': {'safe': 1, 'parent': '[Circular]'},
    });

    const benignCyclic: Record<string, unknown> = {'safe': 1};
    benignCyclic['self'] = benignCyclic;
    expect(redactValue(benignCyclic)).toBe(benignCyclic);

    const benign = {'safe': {'count': 42}, 'list': ['ok']};
    expect(redactValue(benign)).toBe(benign);

    const jscErr = new Error('wr_code=jscSec1');
    jscErr.stack = 'fn@bundle.js:12:3\ncaller@bundle.js:45:6';
    const redactedJscErr = redactValue(jscErr) as Error;
    expect(redactedJscErr).toBeInstanceOf(Error);
    expect(redactedJscErr.message).toBe(`wr_code=${REDACTED_VALUE}`);
    expect(redactedJscErr.stack).toBe(
      `Error: wr_code=${REDACTED_VALUE}\nfn@bundle.js:12:3\ncaller@bundle.js:45:6`,
    );

    const errWithCause = Object.assign(new Error('outer failure'), {
      'wr_code': 'attachedSec3',
    }) as Error & {cause?: unknown};
    errWithCause.cause = new Error('inner wr_code=causeSec2');
    const redactedErrWithCause = redactValue(errWithCause) as Error & {
      cause?: unknown;
    };
    expect(redactedErrWithCause).toBeInstanceOf(Error);
    expect(String(redactedErrWithCause)).toBe('Error: outer failure');
    expect(redactedErrWithCause.cause).toBeInstanceOf(Error);
    expect((redactedErrWithCause.cause as Error).message).toBe(
      `inner wr_code=${REDACTED_VALUE}`,
    );
    expect(
      (redactedErrWithCause as unknown as Record<string, unknown>)['wr_code'],
    ).toBe(REDACTED_VALUE);
  });

  it('redacts hyphen-prefixed space flags, quoted arrays, JSON scalars/containers, and key-colon log lines', () => {
    expect(redact('yts test --authorization Bearer -abc_123 --verbose')).toBe(
      `yts test --authorization Bearer ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test --wr_code -abc_123 --verbose')).toBe(
      `yts test --wr_code ${REDACTED_VALUE} --verbose`,
    );
    expect(redact('yts test "--wr_code -abc_123" --verbose')).toBe(
      `yts test "--wr_code ${REDACTED_VALUE}" --verbose`,
    );
    expect(
      redact('yts test "--authorization Bearer -abc_123" --verbose'),
    ).toBe(`yts test "--authorization Bearer ${REDACTED_VALUE}" --verbose`);
    expect(
      redact(
        JSON.stringify([
          'node',
          '--wr_code=sec ret',
          '--authorization=Bearer tok 2',
        ]),
      ),
    ).toBe(
      `["node","--wr_code=${REDACTED_VALUE}","--authorization=Bearer ${REDACTED_VALUE}"]`,
    );
    expect(redact('yts test --wr_code -v')).toBe('yts test --wr_code -v');

    expect(
      redact(
        '{"wr_code":12345,"accessToken":["tok1","tok2"],"safe":["keep"],"empty":null}',
      ),
    ).toBe(
      `{"wr_code":${REDACTED_VALUE},"accessToken":${REDACTED_VALUE},"safe":["keep"],"empty":null}`,
    );
    expect(
      redact(
        JSON.stringify(JSON.stringify({'accessToken': ['a]b', 'c']})),
      ),
    ).toBe(JSON.stringify(`{"accessToken":${REDACTED_VALUE}}`));
    expect(redact('{ wr_code: 12345, accessToken: true, other: 1 }')).toBe(
      `{ wr_code: ${REDACTED_VALUE}, accessToken: ${REDACTED_VALUE}, other: 1 }`,
    );
    expect(
      redact(
        '[,,[["wr_code",12345],["access_token",["t1","t2"]],["other",99]]]',
      ),
    ).toBe(
      `[,,[["wr_code",${REDACTED_VALUE}],["access_token",${REDACTED_VALUE}],["other",99]]]`,
    );
    expect(redact('{"foo.wr_code":"keep"}')).toBe('{"foo.wr_code":"keep"}');

    expect(redact('wr_code: secret123')).toBe(`wr_code: ${REDACTED_VALUE}`);
    expect(redact('Launching wr_code: abc-123, access_token: tok_456.')).toBe(
      `Launching wr_code: ${REDACTED_VALUE}, access_token: ${REDACTED_VALUE}.`,
    );
    expect(redact('Authorization: null')).toBe('Authorization: null');
    expect(redact('Authorization: undefined')).toBe('Authorization: undefined');
    expect(redact('Authorization: undefined nextword')).toBe(
      'Authorization: undefined nextword',
    );
    expect(redact('Authorization: null, status: 401')).toBe(
      'Authorization: null, status: 401',
    );
    expect(redact('wr_code: null')).toBe('wr_code: null');
    expect(redact('wr_code: undefined')).toBe('wr_code: undefined');
    expect(redact('wr_code:\nnext: 1')).toBe('wr_code:\nnext: 1');

    expect(
      redact(
        'Authorization: AWS4-HMAC-SHA256 Credential=AKIA123/20261120/us-east-1/s3/aws4_request, ' +
          'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
          'Signature=fe5f80f77d5fa3beca038a248ff027d0445342fe2855ddc963176630326f1024',
      ),
    ).toBe(`Authorization: AWS4-HMAC-SHA256 ${REDACTED_VALUE}`);
    expect(
      redact(
        'Authorization: CustomSig SignedHeaders=host;x-amz-date, Signature=sig999; status=200',
      ),
    ).toBe(`Authorization: ${REDACTED_VALUE}; status=200`);
  });

  it('redacts 3x and 4x escaped JSON payloads, CLI flags, containers, and JSPB tuples without swallowing siblings', () => {
    const rawPayload: Record<string, string> = {
      'wr_code': 'sec"ret\\',
      'other': 'keepMe',
    };
    const serialized3 = JSON.stringify(
      JSON.stringify(JSON.stringify(rawPayload)),
    );
    const expected3 = JSON.stringify(
      JSON.stringify(
        JSON.stringify({'wr_code': REDACTED_VALUE, 'other': 'keepMe'}),
      ),
    );
    expect(redact(serialized3)).toBe(expected3);
    const rawThreeBackslashJson = serialized3.slice(3, -3);
    expect(rawThreeBackslashJson).toContain(
      '\\'.repeat(3) + '"wr_code' + '\\'.repeat(3) + '":',
    );
    expect(redact(rawThreeBackslashJson)).toBe(expected3.slice(3, -3));

    const serialized4 = JSON.stringify(serialized3);
    const expected4 = JSON.stringify(expected3);
    expect(redact(serialized4)).toBe(expected4);

    const arrToken3 = JSON.stringify(
      JSON.stringify(JSON.stringify(['tok1', 'tok2'])),
    ).slice(3, -3);
    const container3 = JSON.stringify(
      JSON.stringify(
        JSON.stringify({'accessToken': ['tok1', 'tok2'], 'other': 'keepMe'}),
      ),
    );
    expect(container3).toContain(arrToken3);
    expect(redact(container3)).toBe(
      container3.replace(arrToken3, REDACTED_VALUE),
    );

    const b3 = '\\'.repeat(3);
    const b7 = '\\'.repeat(7);
    const threeBackslashCli =
      `cmd --wr_code=${b3}"ab${b7}"cd${b3}" --other=ok`;
    expect(redact(threeBackslashCli)).toBe(
      `cmd --wr_code=${b3}"${REDACTED_VALUE}${b3}" --other=ok`,
    );

    const jspb3 = JSON.stringify(
      JSON.stringify(
        JSON.stringify([
          ['wr_code', 'jspbSec3'],
          ['other', 'keepMe'],
        ]),
      ),
    );
    const expectedJspb3 = JSON.stringify(
      JSON.stringify(
        JSON.stringify([
          ['wr_code', REDACTED_VALUE],
          ['other', 'keepMe'],
        ]),
      ),
    );
    expect(redact(jspb3)).toBe(expectedJspb3);
  });

  it('bounds depth, handles deep-then-shallow shared refs, keeps DAG/cycle work linear, skips binary buffers, and guards getters', () => {
    const binaryBuf = new Uint8Array(500000);
    expect(redactValue(binaryBuf)).toBe(binaryBuf);

    // Benign and secret 28-level diamond DAGs are traversed linearly (1 leaf read).
    let benignLeafReads = 0;
    const benignLeaf: Record<string, unknown> = {};
    Object.defineProperty(benignLeaf, 'ok', {
      enumerable: true,
      get() {
        benignLeafReads++;
        return 1;
      },
    });
    let benignDag: Record<string, unknown> = benignLeaf;
    let secretLeafReads = 0;
    const secretLeaf: Record<string, unknown> = {};
    Object.defineProperty(secretLeaf, 'msg', {
      enumerable: true,
      get() {
        secretLeafReads++;
        return 'wr_code=leafSec';
      },
    });
    let secretDag: Record<string, unknown> = secretLeaf;
    for (let i = 0; i < 28; i++) {
      benignDag = {'left': benignDag, 'right': benignDag};
      secretDag = {'left': secretDag, 'right': secretDag};
    }
    expect(redactValue(benignDag)).toBe(benignDag);
    expect(benignLeafReads).toBe(1);
    let cursor = redactValue(secretDag) as Record<string, unknown>;
    for (let i = 0; i < 28; i++) {
      cursor = cursor['left'] as Record<string, unknown>;
    }
    expect(cursor['msg']).toBe(`wr_code=${REDACTED_VALUE}`);
    expect(secretLeafReads).toBe(1);

    // Cyclic 28-level diamond DAGs with `.parent` and `.root` back-references also stay linear.
    let cyclicLeafReads = 0;
    const cyclicRoot: Record<string, unknown> = {'wr_code': 'rootSec'};
    const cyclicNodes: Array<Record<string, unknown>> = [cyclicRoot];
    let prevNode = cyclicRoot;
    for (let i = 1; i <= 27; i++) {
      const node: Record<string, unknown> = {
        'parent': prevNode,
        'root': cyclicRoot,
      };
      cyclicNodes.push(node);
      prevNode = node;
    }
    const cyclicLeaf: Record<string, unknown> = {
      'parent': prevNode,
      'root': cyclicRoot,
    };
    Object.defineProperty(cyclicLeaf, 'ok', {
      enumerable: true,
      get() {
        cyclicLeafReads++;
        return 1;
      },
    });
    for (let i = 27; i >= 0; i--) {
      const child = i === 27 ? cyclicLeaf : cyclicNodes[i + 1];
      cyclicNodes[i]['left'] = child;
      cyclicNodes[i]['right'] = child;
    }
    const redactedCyclicDag = redactValue(cyclicRoot) as Record<string, unknown>;
    expect(redactedCyclicDag['wr_code']).toBe(REDACTED_VALUE);
    let cycCursor = redactedCyclicDag;
    for (let i = 0; i < 28; i++) {
      cycCursor = cycCursor['left'] as Record<string, unknown>;
      expect(cycCursor['parent']).toBe('[Circular]');
      expect(cycCursor['root']).toBe('[Circular]');
    }
    expect(cycCursor['ok']).toBe(1);
    expect(cyclicLeafReads).toBeLessThanOrEqual(2);

    // Shared subtree reached past MAX_REDACT_DEPTH on deep branch still redacts on shallow branch.
    const sharedDeepLeaf: Record<string, unknown> = {'wr_code': 'sharedSec'};
    const sharedHolder: Record<string, unknown> = {'inner': sharedDeepLeaf};
    let deepWrap: Record<string, unknown> = sharedHolder;
    for (let i = 0; i < 31; i++) {
      deepWrap = {'next': deepWrap};
    }
    const deepAndShallow = {
      'deep': deepWrap,
      'shallow': sharedHolder,
    };
    const redactedMixedDepth = redactValue(deepAndShallow) as Record<
      string,
      unknown
    >;
    const shallowOut = redactedMixedDepth['shallow'] as Record<string, unknown>;
    expect((shallowOut['inner'] as Record<string, unknown>)['wr_code']).toBe(
      REDACTED_VALUE,
    );

    // Direct object at depth >= 32 and also referenced shallowly still redacts on shallow branch.
    let deepLeafWrap: Record<string, unknown> = sharedDeepLeaf;
    for (let i = 0; i < 32; i++) {
      deepLeafWrap = {'next': deepLeafWrap};
    }
    const redactedDirectDepth = redactValue({
      'deep': deepLeafWrap,
      'shallow': sharedDeepLeaf,
    }) as Record<string, unknown>;
    expect(
      (redactedDirectDepth['shallow'] as Record<string, unknown>)['wr_code'],
    ).toBe(REDACTED_VALUE);

    let deepChain: Record<string, unknown> = {'wr_code': 'beyondLimit'};
    for (let i = 0; i < 50; i++) {
      deepChain = {'next': deepChain};
    }
    expect(() => redactValue(deepChain)).not.toThrow();

    const throwingObj: Record<string, unknown> = {'wr_code': 'sec'};
    Object.defineProperty(throwingObj, 'toString', {
      enumerable: true,
      get() {
        throw new Error('throwing toString getter');
      },
    });
    expect(() => redactValue(throwingObj)).not.toThrow();
    expect((redactValue(throwingObj) as Record<string, unknown>)['wr_code']).toBe(
      REDACTED_VALUE,
    );

    const AggregateErrorCtor = (
      getGlobal() as {
        AggregateError?: new (
          errors: unknown[],
          message?: string,
        ) => Error & {errors: unknown[]};
      }
    ).AggregateError;
    expect(AggregateErrorCtor).toBeDefined();
    if (AggregateErrorCtor) {
      const childOnlyAgg = new AggregateErrorCtor(
        [new Error('child wr_code=childAggSec')],
        'all calls failed',
      );
      const redactedChildAgg = redactValue(childOnlyAgg) as Error & {
        errors: unknown[];
      };
      expect(redactedChildAgg).toBeInstanceOf(AggregateErrorCtor);
      expect(redactedChildAgg.message).toBe('all calls failed');
      expect(Array.isArray(redactedChildAgg.errors)).toBeTrue();
      expect((redactedChildAgg.errors[0] as Error).message).toBe(
        `child wr_code=${REDACTED_VALUE}`,
      );

      const outerOnlyAgg = new AggregateErrorCtor(
        [new Error('first failed'), new Error('second wr_code=child2Sec')],
        'batch error wr_code=outerAggSec',
      );
      const redactedOuterAgg = redactValue(outerOnlyAgg) as Error & {
        errors: unknown[];
      };
      expect(redactedOuterAgg).toBeInstanceOf(AggregateErrorCtor);
      expect(redactedOuterAgg.message).toBe(`batch error wr_code=${REDACTED_VALUE}`);
      expect(redactedOuterAgg.errors.length).toBe(2);
      expect((redactedOuterAgg.errors[0] as Error).message).toBe('first failed');
      expect((redactedOuterAgg.errors[1] as Error).message).toBe(
        `second wr_code=${REDACTED_VALUE}`,
      );
    }
  });

  it('redacts records and thrown error values cleanly', () => {
    expect(
      redactRecord({
        'wr_code': 'sec',
        'nested': {'access_token': 'tok'},
        'ok': 1,
      }),
    ).toEqual({
      'wr_code': REDACTED_VALUE,
      'nested': {'access_token': REDACTED_VALUE},
      'ok': 1,
    });
    const safeRec: Record<string, unknown> = {'ok': 1, 'list': ['a']};
    expect(redactRecord(safeRec)).toBe(safeRec);

    expect(redactErrorText('wr_code=strSec')).toBe(`wr_code=${REDACTED_VALUE}`);
    expect(
      redactErrorText({
        message: new URL('https://youtube.com/tv?wr_code=urlMsgSec'),
      }),
    ).toBe(`https://youtube.com/tv?wr_code=${REDACTED_VALUE}`);
    expect(
      redactErrorText(new URL('https://youtube.com/tv?wr_code=urlObjSec')),
    ).toBe(`https://youtube.com/tv?wr_code=${REDACTED_VALUE}`);
    const nullProtoErr = Object.create(null) as Record<string, unknown>;
    nullProtoErr['wr_code'] = 'nullProtoSec';
    expect(redactErrorText(nullProtoErr)).toBe(
      `{"wr_code":"${REDACTED_VALUE}"}`,
    );
    expect(
      redactErrorText({
        toString() {
          throw new Error('broken toString');
        },
        'wr_code': 'fallbackSec',
      }),
    ).toBe(`{"wr_code":"${REDACTED_VALUE}"}`);
  });

  it('handles pathological repeated ANSI escapes and backslashes linearly', () => {
    const ansiInput = '\u001b[0m'.repeat(20000) + 'Authorization: Bearer tok';
    expect(redact(ansiInput)).toContain(`Authorization: Bearer ${REDACTED_VALUE}`);
    expect(redact('{"wr_code":"' + '\\\\'.repeat(10000) + '"}')).toBe(
      `{"wr_code":"${REDACTED_VALUE}"}`,
    );
    redact('{"wr_code":"' + '\\'.repeat(20000));
    redact('{\\"wr_code\\":\\"' + '\\'.repeat(20000));
    redact('{\\\\\\"wr_code\\\\\\":\\\\\\"' + '\\'.repeat(20000));
    expect(
      redact('{"other":"' + '\\'.repeat(20000) + '","wr_code":"tok"}'),
    ).toContain(`"wr_code":"${REDACTED_VALUE}"`);
  });
});
