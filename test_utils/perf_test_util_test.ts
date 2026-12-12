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

import {PerfTestUtil} from './perf_test_util';

interface MockVideoState {
  currentTime: number;
}

function createMockVideoElement(
  initialState: Partial<MockVideoState> = {},
): {video: HTMLVideoElement; state: MockVideoState} {
  const state: MockVideoState = {
    currentTime: 0,
    ...initialState,
  };
  const video = {
    get currentTime() {
      return state.currentTime;
    },
    getVideoPlaybackQuality: () => ({
      creationTime: 0,
      corruptedVideoFrames: 0,
      droppedVideoFrames: 0,
      totalVideoFrames: 0,
      totalFrameDelay: 0,
    }),
  };
  return {video: video as unknown as HTMLVideoElement, state};
}

describe('PerfTestUtil', () => {
  let failSpy: jasmine.Spy;
  let currentNowMs: number;

  beforeEach(() => {
    currentNowMs = 1000;
    spyOn(performance, 'now').and.callFake(() => currentNowMs);
    failSpy = spyOn(globalThis, 'fail');
  });

  describe('startTracking', () => {
    it('records baseline timestamps and marks tracking as started', () => {
      const {video, state} = createMockVideoElement({currentTime: 12.25});
      const util = new PerfTestUtil(video);

      expect(util.isTrackingStarted()).toBeFalse();

      currentNowMs = 2000;
      util.startTracking();
      expect(util.isTrackingStarted()).toBeTrue();

      state.currentTime = 19.25;
      currentNowMs = 5500; // 7.00s video / 3.50s wall = 2.000x
      util.assertPlaybackRate(2);

      expect(failSpy).not.toHaveBeenCalled();
    });
  });

  describe('assertPlaybackRate', () => {
    it('fails when tracking was not started', () => {
      const {video} = createMockVideoElement({currentTime: 7});
      const util = new PerfTestUtil(video);

      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        'Playback rate tracking was not started.',
      );
    });

    it('fails when elapsed wall time is zero', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 1000;
      util.startTracking();

      state.currentTime = 7;
      currentNowMs = 1000;
      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        'Elapsed wall time is zero or negative.',
      );
    });

    it('fails when elapsed wall time is negative', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 2000;
      util.startTracking();

      state.currentTime = 7;
      currentNowMs = 1500;
      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        'Elapsed wall time is zero or negative.',
      );
    });

    it('passes at exact 0.249 below expectedRate', () => {
      const {video, state} = createMockVideoElement({currentTime: 12.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 2000;
      util.startTracking();

      state.currentTime = 19.254;
      currentNowMs = 6000; // 7.004s / 4.000s = 1.751x for 2.00x (err 0.249)
      util.assertPlaybackRate(2);

      expect(failSpy).not.toHaveBeenCalled();
    });

    it('passes at exact 0.249 above expectedRate', () => {
      const {video, state} = createMockVideoElement({currentTime: 12.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 2000;
      util.startTracking();

      state.currentTime = 21.246;
      currentNowMs = 6000; // 8.996s / 4.000s = 2.249x for 2.00x (err 0.249)
      util.assertPlaybackRate(2);

      expect(failSpy).not.toHaveBeenCalled();
    });

    it('fails just outside 0.249 below and above expectedRate', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 1000;
      util.startTracking();

      state.currentTime = 7.25;
      currentNowMs = 5000; // 7.00s / 4.00s = 1.750x for 2.00x (err 0.250)
      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(1\.750x\) is more than 0\.249x away from the requested rate \(2x\)/,
        ),
      );

      failSpy.calls.reset();
      state.currentTime = 11.5;
      currentNowMs = 6000; // 11.25s / 5.00s = 2.250x for 2.00x (err 0.250)
      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(2\.250x\) is more than 0\.249x away from the requested rate \(2x\)/,
        ),
      );
    });

    it('fails when 2x playback runs at 1x effective speed', () => {
      const {video, state} = createMockVideoElement({currentTime: 12.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 2000;
      util.startTracking();

      state.currentTime = 19.25;
      currentNowMs = 9000; // 7.00s / 7.00s = 1.000x instead of 2.00x
      util.assertPlaybackRate(2);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(1\.000x\) is more than 0\.249x away from the requested rate \(2x\)/,
        ),
      );
    });

    it('fails when 1.25x playback falls back to 1.000x speed', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 1000;
      util.startTracking();

      state.currentTime = 7.25;
      currentNowMs = 8000; // 7.00s / 7.00s = 1.000x
      util.assertPlaybackRate(1.25);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(1\.000x\) is more than 0\.249x away from the requested rate \(1\.25x\)/,
        ),
      );
    });

    it('fails when 4x playback runs at 3.5x effective speed', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 1000;
      util.startTracking();

      state.currentTime = 7.25;
      currentNowMs = 3000; // 7.00s / 2.00s = 3.500x
      util.assertPlaybackRate(4);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(3\.500x\) is more than 0\.249x away from the requested rate \(4x\)/,
        ),
      );
    });

    it('verifies mismatched rate if assertPlaybackRate is called for <=1x', () => {
      const {video, state} = createMockVideoElement({currentTime: 0.25});
      const util = new PerfTestUtil(video);
      currentNowMs = 1000;
      util.startTracking();

      state.currentTime = 4.25;
      currentNowMs = 3000; // 4.00s / 2.00s = 2.000x
      util.assertPlaybackRate(0.5);

      expect(failSpy).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Measured playback rate \(2\.000x\) is more than 0\.249x away from the requested rate \(0\.5x\)/,
        ),
      );
    });
  });
});
