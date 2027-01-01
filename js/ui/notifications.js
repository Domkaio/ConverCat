/**
 * Accessible toast notifications and screen-reader announcements.
 */

const TOAST_DURATION_MS = 4500;
const MAX_VISIBLE_TOASTS = 4;

/**
 * Show a toast notification.
 * @param {string} message
 * @param {'info' | 'ok' | 'warn' | 'err'} [type]
 * @param {number} [durationMs]
 */
export function notify(message, type = 'info', durationMs = TOAST_DURATION_MS) {
  const container = document.getElementById('toasts');
  if (!container) return;

  while (container.children.length >= MAX_VISIBLE_TOASTS) {
    container.firstElementChild?.remove();
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.setAttribute('role', type === 'err' ? 'alert' : 'status');
  toast.textContent = String(message || '');
  container.append(toast);

  requestAnimationFrame(() => toast.classList.add('in'));

  const dismiss = () => {
    toast.classList.remove('in');
    setTimeout(() => toast.remove(), 350);
  };

  const timer = setTimeout(dismiss, durationMs);
  toast.addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
  });
}

/**
 * Announce a message exclusively to assistive technologies via the polite live region.
 * @param {string} message
 */
export function announce(message) {
  const live = document.getElementById('srStatus');
  if (!live) return;
  live.textContent = '';
  requestAnimationFrame(() => {
    live.textContent = String(message || '');
  });
}
