/**
 * Safe localStorage wrapper that degrades gracefully in private browsing
 * or restricted storage environments.
 */

class StorageService {
  constructor() {
    this._memory = new Map();
    this._available = this._probe();
  }

  _probe() {
    try {
      if (typeof localStorage === 'undefined') return false;
      const key = '__convercat_probe__';
      localStorage.setItem(key, '1');
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  getItem(key) {
    if (this._available) {
      try {
        return localStorage.getItem(key);
      } catch {
        // Fallback to memory cache
      }
    }
    return this._memory.has(key) ? this._memory.get(key) : null;
  }

  setItem(key, value) {
    const str = String(value);
    this._memory.set(key, str);
    if (this._available) {
      try {
        localStorage.setItem(key, str);
      } catch {
        // Storage quota exceeded or blocked; keep in memory without crashing
      }
    }
  }

  getJSON(key, fallback = null) {
    const raw = this.getItem(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  setJSON(key, value) {
    try {
      this.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore non-serializable values
    }
  }
}

export const storageService = new StorageService();
