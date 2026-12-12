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

import {toError} from './error';

describe('toError', () => {
  it('returns existing Error instances unchanged', () => {
    const err = new TypeError('invalid argument');
    expect(toError(err)).toBe(err);
  });

  it('wraps non-Error values in an Error with stringified message', () => {
    expect(toError('boom')).toEqual(new Error('boom'));
    expect(toError(42)).toEqual(new Error('42'));
    expect(toError(undefined)).toEqual(new Error('undefined'));
    expect(toError(null)).toEqual(new Error('null'));
  });
});
