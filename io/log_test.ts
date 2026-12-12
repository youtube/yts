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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {updateOverrideConfigValues} from './config';
import {ConsoleMethod, log} from './log';

describe('log', () => {
  beforeAll(() => {
    listenConsole('log');
    listenConsole('error');
    listenConsole('warn');
    listenConsole('debug');
    log.enable();
  });

  afterAll(() => {
    log.disable();
    resetConsole('log');
    resetConsole('error');
    resetConsole('warn');
    resetConsole('debug');
  });

  const originals: Partial<Console> = {};

  let messages: Array<{
    method: ConsoleMethod;
    data: unknown[];
  }> = [];

  function listenConsole(method: ConsoleMethod) {
    // tslint:disable-next-line:no-dict-access-on-struct-type
    originals[method] = console[method];

    // tslint:disable-next-line:no-dict-access-on-struct-type
    console[method] = (...args: unknown[]) => {
      messages.push({
        method,
        data: args,
      });
    };
  }

  function resetConsole(method: ConsoleMethod) {
    const original = originals[method];
    if (original) {
      // tslint:disable-next-line:no-dict-access-on-struct-type
      console[method] = original;
    }
  }

  afterEach(() => {
    messages = [];
    log.colors = false;
    log.time = false;
    log.verboseStdout = false;
    log.verboseOutputFile = undefined;
  });

  it('verbose getter', () => {
    expect(log.verbose).toBeFalse();
    log.verboseStdout = true;
    expect(log.verbose).toBeTrue();
    log.verboseStdout = false;
    log.verboseOutputFile = '/tmp/yts.log';
    expect(log.verbose).toBeTrue();
  });

  it('colors', () => {
    log.colors = true;
    log.verboseStdout = true;
    console.log('log1');
    console.error('error1');
    console.debug('debug1');
    expect(messages.length).toBe(3);
    expect(messages[0].method).toBe('log');
    expect(messages[0].data[0]).toEqual('log1');
    expect(messages[1].method).toBe('error');
    expect(messages[1].data).toEqual(['\u001b[31merror1\u001b[39m']);
    expect(messages[2].method).toBe('debug');
    expect(messages[2].data).toEqual(['\u001b[2mdebug1\u001b[22m']);
  });

  function checkTimestamp(s: string) {
    const regex = /\d\d\:\d\d\:\d\d\.\d\d\d/;
    if (!regex.test(s)) {
      fail(`${s} didn't match ${regex}`);
    }
  }

  it('time', () => {
    log.time = true;
    console.log('log1');
    console.error('error1');
    expect(messages.length).toBe(2);
    expect(messages[0].method).toBe('log');
    checkTimestamp(messages[0].data[0] as string);
    expect(messages[0].data[1]).toEqual('log1');
    expect(messages[1].method).toBe('error');
    checkTimestamp(messages[1].data[0] as string);
    expect(messages[1].data[1]).toEqual('error1');
  });

  it('verboseStdout', () => {
    console.debug('debug1');
    log.verboseStdout = true;
    console.debug('debug2');
    log.verboseStdout = false;
    console.debug('debug3');
    expect(messages.length).toBe(1);
    expect(messages[0].method).toBe('debug');
    expect(messages[0].data).toEqual(['debug2']);
  });

  it('proto message formatting', () => {
    log.verboseStdout = true;
    const fakeProto = {
      toJsonValue: () => [
        null,
        null,
        null,
        [null, 'incrementCounter', null, 95],
      ],
    };
    expect(log.proto(fakeProto)).toBe('[,,,[,"incrementCounter",,95]]');
    console.debug('WEBSOCKET.SEND', fakeProto);
    expect(messages.length).toBe(1);
    expect(messages[0].method).toBe('debug');
    expect(messages[0].data).toEqual([
      'WEBSOCKET.SEND',
      '[,,,[,"incrementCounter",,95]]',
    ]);
  });

  it('redacts secrets at stdout and verboseOutputFile sinks without altering log.proto', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yts_log_test_'));
    const verbosePath = path.join(tempDir, 'verbose.log');
    try {
      log.verboseStdout = true;
      log.verboseOutputFile = verbosePath;
      console.log('agentUrl: https://www.youtube.com/tv?wr_code=secret123&a=1');
      console.debug(
        'Body: redirect=https%3A%2F%2Fwww.youtube.com%2Ftv%3Fwr_code%3Dsecret456%26b%3D2',
      );
      const err = new Error('failed for https://youtube.com/tv?wr_code=err789');
      err.stack =
        'Error: failed for https://youtube.com/tv?wr_code=err789\n' +
        '    at test (https://youtube.com/tv?wr_code=err789:1:1)';
      console.error(err);
      console.log({wr_code: 'obj999', access_token: 'tok999', safe: 'ok'});
      console.log('--wr_code', 'flag999');
      console.log('Authorization:', 'Bearer splitTok999');

      const fakeProtoWithFlags = {
        toJsonValue: () => [
          null,
          [
            ['wr_code', 'proto999'],
            ['other', 'keep'],
          ],
        ],
      };
      console.debug('WEBSOCKET.SEND', fakeProtoWithFlags);

      expect(messages.length).toBe(7);
      expect(messages[0].data[0]).toBe(
        'agentUrl: https://www.youtube.com/tv?wr_code=<REDACTED>&a=1',
      );
      expect(messages[1].data[0]).toBe(
        'Body: redirect=https%3A%2F%2Fwww.youtube.com%2Ftv%3Fwr_code%3D<REDACTED>%26b%3D2',
      );
      expect(messages[2].data[0]).toBe(
        'Error: failed for https://youtube.com/tv?wr_code=<REDACTED>\n' +
          '    at test (https://youtube.com/tv?wr_code=<REDACTED>:1:1)',
      );
      expect(messages[3].data[0]).toBe(
        "{ wr_code: '<REDACTED>', access_token: '<REDACTED>', safe: 'ok' }",
      );
      expect(messages[4].data).toEqual(['--wr_code', '<REDACTED>']);
      expect(messages[5].data).toEqual(['Authorization:', '<REDACTED>']);
      expect(messages[6].data).toEqual([
        'WEBSOCKET.SEND',
        '[,[["wr_code","<REDACTED>"],["other","keep"]]]',
      ]);

      const verboseContents = fs.readFileSync(verbosePath, 'utf8');
      expect(verboseContents).toContain('wr_code=<REDACTED>');
      expect(verboseContents).toContain('["wr_code","<REDACTED>"]');
      expect(verboseContents).not.toContain('secret123');
      expect(verboseContents).not.toContain('secret456');
      expect(verboseContents).not.toContain('err789');
      expect(verboseContents).not.toContain('flag999');
      expect(verboseContents).not.toContain('splitTok999');
      expect(verboseContents).not.toContain('proto999');
    } finally {
      log.verboseOutputFile = undefined;
      fs.rmSync(tempDir, {recursive: true, force: true});
    }
  });

  it('redacts colored warn/error/debug starts, three-part splits, and non-string flag values', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yts_log_color_'));
    const verbosePath = path.join(tempDir, 'verbose.log');
    try {
      log.colors = true;
      log.verboseStdout = true;
      log.verboseOutputFile = verbosePath;

      console.warn('--wr_code=warnSecret1');
      console.error('Authorization: SAPISIDHASH errHash2');
      console.debug('{"wr_code":"debugJson3"}');
      console.warn(new Error('--access_token=errObjSecret4'));
      console.log('Authorization:', 'Bearer', 'threePartTok5');
      console.log('Authorization:', 'SAPISIDHASH', 'threePartHash6');
      console.warn('--authorization', 'CustomScheme', 'threePartCustom7');
      console.log('--wr_code', 987654);
      console.error('--access_token', true);
      console.log('--authorization=', 'Bearer', 'eqSplitTok8');
      console.log('Authorization:', '-hyphenTok9');
      console.log('Authorization:', 'Bearer', '-hyphenSplitTok10');
      console.log('--authorization', 'Bearer', '-hyphenCliTok11');
      const jscErr = new Error('wr_code=jscConsole12');
      jscErr.stack = 'fn@bundle.js:10:2\ncaller@bundle.js:20:4';
      console.error(jscErr);
      console.log('wr_code=multiSec1 Authorization: Bearer', 'multiSec2');
      console.log('--authorization', '=', 'Bearer', 'eqFourTok3');
      console.log('--authorization', '=', 'CustomScheme', 'customFourTok4');
      console.log('--authorization', '=Bearer', 'eqThreeTok5');
      console.log('Authorization:', 'Bearer', {raw: 'objTok6'});
      console.log('Authorization: Bearer', {raw: 'objTok7'});
      console.log('wr_code=', 'eqArgSec8');
      console.log('https://youtube.com/tv?wr_code=', 'urlEqSec9');
      console.log('--wr_code', '-singleHyphenSec10');
      console.log('Authorization: CustomScheme', 'customTwoPartSec11');
      console.log('Authorization', ':', 'Bearer', 'colonFourBearerSec12');
      console.log('Authorization', ':', 'CustomScheme', 'colonFourCustomSec13');
      console.error(
        'Authorization:',
        new Error('timeout wr_code=bareErrSec14'),
      );

      expect(messages.length).toBe(27);
      expect(messages[0].data).toEqual(['\u001b[33m--wr_code=<REDACTED>\u001b[39m']);
      expect(messages[1].data).toEqual([
        '\u001b[31mAuthorization: SAPISIDHASH <REDACTED>\u001b[39m',
      ]);
      expect(messages[2].data).toEqual([
        '\u001b[2m{"wr_code":"<REDACTED>"}\u001b[22m',
      ]);
      expect(messages[3].data[0]).toContain('--access_token=<REDACTED>');
      expect(messages[3].data[0]).not.toContain('errObjSecret4');
      expect(messages[4].data).toEqual([
        'Authorization:',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[5].data).toEqual([
        'Authorization:',
        'SAPISIDHASH',
        '<REDACTED>',
      ]);
      expect(messages[6].data).toEqual([
        '\u001b[33m--authorization\u001b[39m',
        '\u001b[33m<REDACTED>\u001b[39m',
        '\u001b[33m<REDACTED>\u001b[39m',
      ]);
      expect(messages[7].data).toEqual(['--wr_code', '<REDACTED>']);
      expect(messages[8].data).toEqual([
        '\u001b[31m--access_token\u001b[39m',
        '\u001b[31m<REDACTED>\u001b[39m',
      ]);
      expect(messages[9].data).toEqual([
        '--authorization=',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[10].data).toEqual(['Authorization:', '<REDACTED>']);
      expect(messages[11].data).toEqual([
        'Authorization:',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[12].data).toEqual([
        '--authorization',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[13].data[0]).toContain('wr_code=<REDACTED>');
      expect(messages[13].data[0]).not.toContain('jscConsole12');
      expect(messages[14].data).toEqual([
        'wr_code=<REDACTED> Authorization: Bearer',
        '<REDACTED>',
      ]);
      expect(messages[15].data).toEqual([
        '--authorization',
        '=',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[16].data).toEqual([
        '--authorization',
        '=',
        '<REDACTED>',
        '<REDACTED>',
      ]);
      expect(messages[17].data).toEqual([
        '--authorization',
        '=Bearer',
        '<REDACTED>',
      ]);
      expect(messages[18].data).toEqual([
        'Authorization:',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[19].data).toEqual([
        'Authorization: Bearer',
        '<REDACTED>',
      ]);
      expect(messages[20].data).toEqual(['wr_code=', '<REDACTED>']);
      expect(messages[21].data).toEqual([
        'https://youtube.com/tv?wr_code=',
        '<REDACTED>',
      ]);
      expect(messages[22].data).toEqual(['--wr_code', '<REDACTED>']);
      expect(messages[23].data).toEqual([
        'Authorization: <REDACTED>',
        '<REDACTED>',
      ]);
      expect(messages[24].data).toEqual([
        'Authorization',
        ':',
        'Bearer',
        '<REDACTED>',
      ]);
      expect(messages[25].data).toEqual([
        'Authorization',
        ':',
        '<REDACTED>',
        '<REDACTED>',
      ]);
      expect(messages[26].data[0]).toContain('Authorization:');
      expect(messages[26].data[1]).toContain(
        'Error: timeout wr_code=<REDACTED>',
      );

      const verboseContents = fs.readFileSync(verbosePath, 'utf8');
      expect(verboseContents).toContain('--wr_code=<REDACTED>');
      expect(verboseContents).toContain('Authorization: SAPISIDHASH <REDACTED>');
      expect(verboseContents).toContain('--wr_code <REDACTED>');
      expect(verboseContents).not.toContain('warnSecret1');
      expect(verboseContents).not.toContain('errHash2');
      expect(verboseContents).not.toContain('debugJson3');
      expect(verboseContents).not.toContain('errObjSecret4');
      expect(verboseContents).not.toContain('threePartTok5');
      expect(verboseContents).not.toContain('threePartHash6');
      expect(verboseContents).not.toContain('threePartCustom7');
      expect(verboseContents).not.toContain('987654');
      expect(verboseContents).not.toContain('eqSplitTok8');
      expect(verboseContents).not.toContain('hyphenTok9');
      expect(verboseContents).not.toContain('hyphenSplitTok10');
      expect(verboseContents).not.toContain('hyphenCliTok11');
      expect(verboseContents).not.toContain('jscConsole12');
      expect(verboseContents).not.toContain('multiSec1');
      expect(verboseContents).not.toContain('multiSec2');
      expect(verboseContents).not.toContain('eqFourTok3');
      expect(verboseContents).not.toContain('customFourTok4');
      expect(verboseContents).not.toContain('eqThreeTok5');
      expect(verboseContents).not.toContain('objTok6');
      expect(verboseContents).toContain('Authorization: Error: timeout wr_code=<REDACTED>');
      expect(verboseContents).not.toContain('objTok7');
      expect(verboseContents).not.toContain('eqArgSec8');
      expect(verboseContents).not.toContain('urlEqSec9');
      expect(verboseContents).not.toContain('singleHyphenSec10');
      expect(verboseContents).not.toContain('customTwoPartSec11');
      expect(verboseContents).not.toContain('colonFourBearerSec12');
      expect(verboseContents).not.toContain('colonFourCustomSec13');
      expect(verboseContents).not.toContain('bareErrSec14');
    } finally {
      log.verboseOutputFile = undefined;
      fs.rmSync(tempDir, {recursive: true, force: true});
    }
  });

  it('logs first line for Errors with cause or attached properties in non-verbose and verbose modes', () => {
    const err = Object.assign(new Error('outer failure'), {
      'wr_code': 'propSecret',
    }) as Error & {cause?: unknown};
    err.cause = new Error('inner wr_code=causeSecret');
    console.error(err);
    expect(messages.length).toBe(1);
    expect(messages[0].data[0]).toBe('Error: outer failure');

    log.verboseStdout = true;
    console.error(err);
    expect(messages.length).toBe(2);
    const verboseOut = messages[1].data[0] as string;
    expect(verboseOut).toContain('Error: outer failure');
    expect(verboseOut).toContain("wr_code: '<REDACTED>'");
    expect(verboseOut).toContain('inner wr_code=<REDACTED>');
    expect(verboseOut).not.toContain('causeSecret');
    expect(verboseOut).not.toContain('propSecret');

    const throwingErr = Object.assign(new Error('getter boom'), {
      'safe_tag': 'okTag',
    });
    Object.defineProperty(throwingErr, 'broken', {
      enumerable: true,
      get() {
        throw new Error('throwing getter');
      },
    });
    expect(() => console.error(throwingErr)).not.toThrow();
    expect(messages.length).toBe(3);
    const throwingOut = messages[2].data[0] as string;
    expect(throwingOut).toContain('Error: getter boom');
    expect(throwingOut).toContain("safe_tag: 'okTag'");

    const aggCtor = (
      global as unknown as {
        AggregateError?: new (errors: unknown[], message?: string) => Error;
      }
    ).AggregateError;
    if (aggCtor) {
      const aggErr = new aggCtor(
        [new Error('child wr_code=aggChildSec')],
        'agg outer',
      );
      console.error(aggErr);
      expect(messages.length).toBe(4);
      const aggOut = messages[3].data[0] as string;
      expect(aggOut).toContain('agg outer');
      expect(aggOut).toContain('child wr_code=<REDACTED>');
      expect(aggOut).not.toContain('aggChildSec');
    }
  });

  it('error without colors', () => {
    const e = new Error('my error');
    console.error(e);
    expect(messages.length).toBe(1);
    expect(messages[0].method).toBe('error');
    expect(messages[0].data[0]).toBe('Error: my error');
  });

  it('error with colors and stack', () => {
    log.colors = true;
    log.verboseStdout = true;
    const e = new Error('my error');
    console.error(e);
    expect(messages.length).toBe(1);
    expect(messages[0].method).toBe('error');
    const stack = messages[0].data[0] as string;
    const lines = stack.split('\n');
    expect(lines[0]).toBe('\u001b[31mError: my error\u001b[39m');
    expect(lines[1].substring(0, 9).split('')).toEqual(
      '\u001b[2m\u001b[31m'.split(''),
    );
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i]).toContain(' at ');
    }
  });

  describe('regex filter', () => {
    it('handles empty log messages', () => {
      console.log('');
      expect(messages.length).toBe(1);
      expect(messages[0].data[0]).toBe('');
    });

    it('handles undefined messages', () => {
      console.log(undefined);
      expect(messages.length).toBe(1);
      expect(messages[0].data[0]).toBe(undefined);
    });

    it('replaces log messages', () => {
      updateOverrideConfigValues({
        devConfig: {
          logRegexFilters: [{find: 'this.+?message', replace: 'replaced'}],
        },
      });
      console.log('this is a message');
      expect(messages.length).toBe(1);
      expect(messages[0].data[0]).toBe('replaced');
    });

    it('deletes log messages', () => {
      updateOverrideConfigValues({
        devConfig: {
          logRegexFilters: [{find: 'this.+?message'}],
        },
      });
      console.log('this is a message');
      expect(messages.length).toBe(0);
    });

    afterAll(() => {
      updateOverrideConfigValues({devConfig: {logRegexFilters: []}});
    });
  });
});
