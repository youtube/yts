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
 * @fileoverview Simple non-streaming synchronous file IO helper class.
 * Stores files in user data folder (exact location is OS-specific). Unit tests
 * can provide in-memory version of this class.
 */

import * as fs from 'fs';
import * as path from 'path';

class Storage {
  /**
   * Subdirectory name under the OS-specific user data directory where CLI data
   * and logs are stored. Defaults to 'yts_server' and is overridden to match
   * the active CLI context when `setCliContext` is called.
   */
  storageDir = 'yts_server';

  write(pathName: string, data: string) {
    pathName = this.getFullDataDirPath(pathName);

    const dir = path.dirname(pathName);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, {recursive: true});
    }

    console.debug(`WRITE ${pathName}`);
    fs.writeFileSync(pathName, data);
  }

  read(pathName: string): string | undefined {
    pathName = this.getFullDataDirPath(pathName);

    if (fs.existsSync(pathName)) {
      return fs.readFileSync(pathName, {encoding: 'utf8'});
    }

    return;
  }

  /** Delete a path */
  remove(pathName: string): void {
    pathName = this.getFullDataDirPath(pathName);
    fs.rmSync(pathName, {recursive: true, force: true});
  }

  /**
   * Creates (if doesn't exist) and returns directory for all YTS CLI logs.
   */
  getLogsDir() {
    const dir = `${this.getDataDir()}/logs`;
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, {recursive: true});
    }
    return dir;
  }

  getFullDataDirPath(pathName: string): string {
    if (!path.isAbsolute(pathName)) {
      return path.join(this.getDataDir(), pathName);
    }
    return pathName;
  }

  getLinuxDataDirPath(pathName: string): string {
    return path.posix.join(
        this.getDataDir('linux', {HOME: '$HOME'}),
        pathName,
    );
  }

  private getDataDir(
      platform: NodeJS.Platform = process.platform,
      env: NodeJS.ProcessEnv = process.env,
  ) {
    let dir = env['APPDATA'];  // Windows
    if (!dir) {
      const home = env['HOME'];
      if (home && home !== '/') {
        if (platform === 'darwin') {
          dir = `${home}/Library/Preferences`; // Mac
        } else {
          // This is the path where the YTS credentials are deployed on YTLR lab servers.
          dir = `${home}/.local/share`; // Linux
        }
      } else {
        const tmp = env['TEST_TMPDIR'];  // some MH setups
        if (tmp) {
          dir = tmp;
        } else {
          dir = '/tmp';
        }
      }
    }
    return (platform === 'linux' ? path.posix : path)
        .join(
            dir,
            this.storageDir,
        );
  }
}

/** Disk-storage API */
export const storage = new Storage();

/**
 * By default, all tests override storage, but this allows a way to get the
 * original implementation within tests that specifically test the storage
 * class.
 */
export const TEST_ONLY = {Storage};
