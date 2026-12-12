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

/**
 * @fileoverview Unit tests for Cobalt lifecycle management utilities.
 */

import 'jasmine';

import {
  Device,
  Script,
} from 'google3/third_party/javascript/yts/devices/interfaces';
import * as testContext from 'google3/third_party/javascript/yts/test_context';
import * as ytsCommon from 'google3/third_party/javascript/yts/yts_common';
import {exitCobalt} from './launch_util';

describe('exitCobalt', () => {
  let mockScript: jasmine.SpyObj<Script>;
  let mockDevice: jasmine.SpyObj<Device>;

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate();
    spyOn(console, 'log');
    spyOn(ytsCommon, 'sleep').and.resolveTo();

    mockScript = jasmine.createSpyObj<Script>('Script', [
      'invoke',
      'invokeIgnoringDisconnect',
      'isConnected',
      'disconnect',
    ]);
    mockScript.isConnected.and.returnValue(true);

    mockDevice = jasmine.createSpyObj<Device>(
        'Device',
        ['stop'],
        {
          deviceType: 'dab',
          activeScript: mockScript,
        },
    );
    mockDevice.stop.and.resolveTo();
    spyOn(testContext, 'deviceUnderTest').and.resolveTo(mockDevice);
  });

  afterEach(() => {
    jasmine.clock().uninstall();
  });

  it('skips teardown when activeScript is disconnected', async () => {
    mockScript.isConnected.and.returnValue(false);

    await exitCobalt();

    expect(mockScript.invokeIgnoringDisconnect).not.toHaveBeenCalled();
    expect(mockDevice.stop).not.toHaveBeenCalled();
  });

  it('skips device.stop for legacy Cobalt (isChrobalt=false)', async () => {
    mockScript.invokeIgnoringDisconnect.and.resolveTo({
      isChrobalt: false,
      waitedForHide: false,
    });

    await exitCobalt();

    expect(mockScript.invokeIgnoringDisconnect).toHaveBeenCalledOnceWith(
        'exitCobalt',
        true,
    );
    expect(mockDevice.stop).not.toHaveBeenCalled();
    expect(mockScript.disconnect).not.toHaveBeenCalled();
  });

  it('uses 200ms settle when Chrobalt waited >=300ms for hide', async () => {
    mockScript.invokeIgnoringDisconnect.and.callFake(async () => {
      jasmine.clock().tick(350);
      return {isChrobalt: true, waitedForHide: true};
    });

    await exitCobalt();

    expect(ytsCommon.sleep).toHaveBeenCalledWith(200);
    expect(ytsCommon.sleep).not.toHaveBeenCalledWith(1500);
    expect(mockDevice.stop).toHaveBeenCalledOnceWith();
    expect(mockScript.disconnect).not.toHaveBeenCalled();
  });

  it('enforces a 500ms minimum total flush window when hide completes in <300ms', async () => {
    mockScript.invokeIgnoringDisconnect.and.callFake(async () => {
      jasmine.clock().tick(100);
      return {isChrobalt: true, waitedForHide: true};
    });

    await exitCobalt();

    expect(ytsCommon.sleep).toHaveBeenCalledWith(400);
    expect(ytsCommon.sleep).not.toHaveBeenCalledWith(1500);
    expect(mockDevice.stop).toHaveBeenCalledOnceWith();
    expect(mockScript.disconnect).not.toHaveBeenCalled();
  });

  it('waits 1500ms and stops non-DIAL device when WebSocket disconnects mid-RPC', async () => {
    mockScript.invokeIgnoringDisconnect.and.resolveTo(undefined);

    await exitCobalt();

    expect(ytsCommon.sleep).toHaveBeenCalledWith(1500);
    expect(mockDevice.stop).toHaveBeenCalledOnceWith();
    expect(mockScript.disconnect).not.toHaveBeenCalled();
  });

  it('skips stop when WebSocket disconnects mid-RPC on DIAL or remote devices', async () => {
    mockScript.invokeIgnoringDisconnect.and.resolveTo(undefined);
    for (const deviceType of ['dial', 'remote'] as const) {
      const specialDevice = jasmine.createSpyObj<Device>('Device', ['stop'], {
        deviceType,
        activeScript: mockScript,
      });
      (testContext.deviceUnderTest as jasmine.Spy).and.resolveTo(specialDevice);

      await exitCobalt(specialDevice);

      expect(specialDevice.stop).not.toHaveBeenCalled();
    }
  });

  it('uses 1500ms fallback delay when Chrobalt did not wait for hide', async () => {
    mockScript.invokeIgnoringDisconnect.and.resolveTo({
      isChrobalt: true,
      waitedForHide: false,
    });

    await exitCobalt();

    expect(ytsCommon.sleep).toHaveBeenCalledWith(1500);
    expect(ytsCommon.sleep).not.toHaveBeenCalledWith(200);
    expect(mockDevice.stop).toHaveBeenCalledOnceWith();
    expect(mockScript.disconnect).not.toHaveBeenCalled();
  });

  it('stops device and disconnects when script times out', async () => {
    mockScript.invokeIgnoringDisconnect.and.returnValue(
        new Promise<never>(() => {}),
    );

    const exitPromise = exitCobalt();
    await Promise.resolve();
    jasmine.clock().tick(5000);
    await exitPromise;

    expect(mockDevice.stop).toHaveBeenCalledOnceWith();
    expect(mockScript.disconnect).toHaveBeenCalledOnceWith();
    expect(ytsCommon.sleep).not.toHaveBeenCalledWith(200);
  });
});
