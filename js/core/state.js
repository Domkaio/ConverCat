/**
 * Central application state with persistence via StorageService.
 */

import { STORAGE_KEYS } from './config.js';
import { events } from './events.js';
import { storageService } from '../services/storage-service.js';

const savedStats = storageService.getJSON(STORAGE_KEYS.STATS, { files: 0, savedBytes: 0 });
const savedPrefs = storageService.getJSON(STORAGE_KEYS.PREFS, {
  imageConcurrency: 3,
  mediaConcurrency: 1,
});

export const appState = {
  activeTab: 'image',
  stats: {
    files: Math.max(0, Number(savedStats?.files) || 0),
    savedBytes: Math.max(0, Number(savedStats?.savedBytes) || 0),
  },
  prefs: {
    imageConcurrency: Number(savedPrefs?.imageConcurrency) || 3,
    mediaConcurrency: Number(savedPrefs?.mediaConcurrency) || 1,
  },
  ffmpegStatus: 'idle', // idle | loading | ready | error
};

export function recordConversionStats(inputBytes, outputBytes) {
  appState.stats.files += 1;
  if (outputBytes < inputBytes) {
    appState.stats.savedBytes += inputBytes - outputBytes;
  }
  storageService.setJSON(STORAGE_KEYS.STATS, appState.stats);
  events.emit('stats:updated', { ...appState.stats });
}

export function updatePreferences(partial) {
  Object.assign(appState.prefs, partial);
  storageService.setJSON(STORAGE_KEYS.PREFS, appState.prefs);
  events.emit('prefs:updated', { ...appState.prefs });
}

export function setActiveTabState(tab) {
  appState.activeTab = tab;
  events.emit('tab:changed', tab);
}

export function setFFmpegStatus(status, detail = '') {
  appState.ffmpegStatus = status;
  events.emit('ffmpeg:status', { status, detail });
}
