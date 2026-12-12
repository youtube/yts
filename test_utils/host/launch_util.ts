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
 * @fileoverview Cobalt lifecycle management utilities.
 */

import {Device, Script} from 'google3/third_party/javascript/yts/devices/interfaces';
import {deviceUnderTest} from 'google3/third_party/javascript/yts/test_context';
import {sleep} from 'google3/third_party/javascript/yts/yts_common';

/**
 * Fallback host-side delay when `exitCobalt(true)` could not observe a hide
 * transition (e.g., already hidden, `USER_ON_EXIT_STRATEGY_NO_EXIT`, or an
 * `h5vcc.system.exit()` error) so persistent storage flushes can complete
 * before `Device.stop()` kills the process.
 */
const CHROBALT_DOM_STORAGE_FLUSH_DELAY_MS = 1500;

/**
 * Brief host-side settle after `h5vcc.system.exit()` hides Chrobalt (which
 * occurs after cookies finish flushing) so fire-and-forget
 * `StoragePartition::Flush()` (`localStorage`) LevelDB commits finish before
 * `Device.stop()` sends `SIGKILL`.
 */
const CHROBALT_POST_EXIT_FLUSH_SETTLE_MS = 200;

/**
 * Minimum total window from invoking `exitCobalt(true)` before `Device.stop()`
 * kills Chrobalt. When no cookies have uncommitted changes,
 * `FlushCookieStore()` and conceal can finish in <100ms while fire-and-forget
 * `localStorage` LevelDB commits are still writing on the background sequence.
 */
const CHROBALT_MIN_LOCAL_STORAGE_FLUSH_MS = 500;

/**
 * Maximum time to wait for the on-device `exitCobalt` script before treating
 * the runtime as suspended/unresponsive and stopping the process from the host.
 */
const EXIT_COBALT_SCRIPT_TIMEOUT_MS = 5000;

/** Arguments for launchCobalt */
export declare interface LaunchCobaltArgs {
  device?: Device;
  scriptModule: string;
  numAttempts?: number;
  reconnectDelayMs?: number;
  reconnectTimeoutOverride?: number;
  applyStickyLoader?: boolean;
  app?: 'YouTube'|'YouTubeTV';
}

/** Attempts to launch Cobalt */
export async function launchCobalt(args: LaunchCobaltArgs): Promise<Script> {
  const numAttempts = args.numAttempts ?? 10;
  const reconnectDelayMs = args.reconnectDelayMs ?? 30_000;
  const device = args.device ?? (await deviceUnderTest());
  const app = args.app;

  for (let attemptNum = 1; attemptNum <= numAttempts; attemptNum++) {
    try {
      if (attemptNum > 1) {
        console.log(
            `Could not reconnect to the yts agent! Waiting ${
                reconnectDelayMs / 1000} sec and trying again.`,
        );
        if (app === 'YouTubeTV') {
          console.log(`Make sure ${app} is installed.`);
        }
        console.log(
            `If the ${
                app} application is currently closed, try manually launching it.`,
        );
        await sleep(reconnectDelayMs);
      }

      const script = await device.launchScript({
        scriptModule: args.scriptModule,
        reconnectTimeoutOverride: args.reconnectTimeoutOverride,
        app,
      });

      if (args.applyStickyLoader === true) {
        await script.invoke('applyStickyLoader');
      }

      return script;
    } catch (e: unknown) {
      continue;
    }
  }
  throw new Error('Failure to launch Cobalt');
}

/**
 * Removes the sticky loader from the Cobalt UI.
 *
 * @param device Optional device instance where the script is currently active.
 *     Pass this when the test launched its script on a separate `Device`
 *     instance (e.g., a `DialDevice` converted via `toDialDevice()`) rather
 *     than the default `deviceUnderTest()`.
 */
export async function removeStickyLoader(device?: Device): Promise<void> {
  try {
    const targetDevice = device ?? (await deviceUnderTest());
    const script = targetDevice.getActiveScript();
    await script.invoke('removeStickyLoader');
  } catch (e: unknown) {
    console.log(
        'Ignoring error that happened while trying to remove sticky loader:',
    );
    console.log(e);
  }
}

/**
 * Exits Cobalt process (compatible with both Cobalt and Chrobalt).
 *
 * @param device Optional device instance where the script is currently active.
 *     Pass this when the test launched its script on a separate `Device`
 *     instance (e.g., a `DialDevice` converted via `toDialDevice()`) rather
 *     than the default `deviceUnderTest()`.
 */
export async function exitCobalt(device?: Device): Promise<void> {
  console.log('exitCobalt');
  try {
    const dut = await deviceUnderTest();
    const targetDevice = device ?? dut;
    const script = targetDevice.activeScript;
    if (!script?.isConnected()) {
      return;
    }
    const exitStartMs = Date.now();
    const invokeResult = await invokeExitCobaltWithTimeout(script);
    const elapsedMs = Date.now() - exitStartMs;
    const stopDevice =
        targetDevice.deviceType === 'dial' ? dut : targetDevice;
    // Platforms with USER_ON_EXIT_STRATEGY_CLOSE (SbSystemRequestStop) or
    // aggressive OS backgrounding can close the WebSocket before the script RPC
    // result reaches the host, resolving invokeIgnoringDisconnect to undefined
    // (disconnected=true). On stop-capable devices (excluding DIAL and Remote),
    // still wait the fallback flush delay and call stopDevice.stop().
    const shouldStopOnDisconnect =
        invokeResult.disconnected &&
        stopDevice.deviceType !== 'dial' &&
        stopDevice.deviceType !== 'remote';
    if (
        invokeResult.timedOut ||
        invokeResult.isChrobalt ||
        shouldStopOnDisconnect
    ) {
      if (stopDevice.deviceType === 'dial') {
        // As an example, FireTV doesn't exit Cobalt process in response to DIAL
        // stop request.
        throw new Error(
            'Cannot exit C26+ via the DIAL interface. Use DAB or ADB instead.',
        );
      }
      if (!invokeResult.timedOut) {
        await sleep(
            invokeResult.waitedForHide
                ? Math.max(
                      CHROBALT_POST_EXIT_FLUSH_SETTLE_MS,
                      CHROBALT_MIN_LOCAL_STORAGE_FLUSH_MS - elapsedMs,
                  )
                : CHROBALT_DOM_STORAGE_FLUSH_DELAY_MS,
        );
      }
      await stopDevice.stop();
      if (invokeResult.timedOut) {
        script.disconnect();
      }
    }
  } catch (e: unknown) {
    console.log('Ignoring error that happened while trying to exit Cobalt:');
    console.log(e);
  }
  await sleep(3000);
}

/**
 * Suspends Cobalt process (compatible with both Cobalt and Chrobalt).
 *
 * @param device Optional device instance where the script is currently active.
 *     Pass this when the test launched its script on a separate `Device`
 *     instance (e.g., a `DialDevice` converted via `toDialDevice()`) rather
 *     than the default `deviceUnderTest()`.
 */
export async function suspendCobalt(device?: Device): Promise<void> {
  console.log('suspendCobalt');
  try {
    const dut = await deviceUnderTest();
    const targetDevice = device ?? dut;
    const script = targetDevice.getActiveScript();
    const isChrobalt = (await script.invoke(
                           'suspendCobalt',
                           /* migratedToDeviceSuspend = */ true,
                           )) as boolean;
    if (isChrobalt) {
      const suspendDevice =
          targetDevice.deviceType === 'dial' ? dut : targetDevice;
      if (suspendDevice.deviceType === 'dial') {
        throw new Error(
            'Cannot suspend C26+ via the DIAL interface. Use DAB or ADB instead.',
        );
      }
      await suspendDevice.suspend();
    }
  } catch (e: unknown) {
    console.log('Ignoring error that happened while trying to suspend Cobalt:');
    console.log(e);
  }
  await sleep(3000);
}

interface ExitCobaltInvokeResult {
  isChrobalt: boolean;
  waitedForHide: boolean;
  disconnected: boolean;
  timedOut: boolean;
}

function parseExitCobaltResult(result: unknown): ExitCobaltInvokeResult {
  if (result === undefined) {
    return {
      isChrobalt: false,
      waitedForHide: false,
      disconnected: true,
      timedOut: false,
    };
  }
  if (typeof result === 'object' && result !== null) {
    const typed = result as {isChrobalt?: unknown; waitedForHide?: unknown};
    return {
      isChrobalt: Boolean(typed.isChrobalt),
      waitedForHide: Boolean(typed.waitedForHide),
      disconnected: false,
      timedOut: false,
    };
  }
  return {
    isChrobalt: Boolean(result),
    waitedForHide: false,
    disconnected: false,
    timedOut: false,
  };
}

/**
 * Invokes `exitCobalt` on the device script with a bounded timeout so a
 * backgrounded or frozen Cobalt runtime cannot stall teardown for a full
 * heartbeat interval.
 */
async function invokeExitCobaltWithTimeout(
    script: Script,
): Promise<ExitCobaltInvokeResult> {
  let timer: ReturnType<typeof setTimeout>|undefined;
  const invokePromise = script
      .invokeIgnoringDisconnect(
          'exitCobalt',
          /* migratedToDeviceStop = */ true,
      )
      .then(parseExitCobaltResult);
  const timeoutPromise = new Promise<ExitCobaltInvokeResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({isChrobalt: false, waitedForHide: false, disconnected: false, timedOut: true});
    }, EXIT_COBALT_SCRIPT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([invokePromise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}
