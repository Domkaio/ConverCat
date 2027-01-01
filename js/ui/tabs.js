/**
 * Accessible tabbed navigation with keyboard arrow support, hash sync,
 * and animated pill indicator.
 */

import { setActiveTabState } from '../core/state.js';

const VALID_TABS = ['image', 'video', 'pdf'];

export function initTabs(onTabSelected) {
  const nav = document.getElementById('tabs');
  const indicator = document.getElementById('ind');
  if (!nav || !indicator) return { openTab: () => {} };

  const buttons = [...nav.querySelectorAll('button[role="tab"]')];
  const panels = [...document.querySelectorAll('section[role="tabpanel"]')];

  const moveIndicator = () => {
    const active = buttons.find((b) => b.classList.contains('on'));
    if (!active) return;
    indicator.style.left = `${active.offsetLeft}px`;
    indicator.style.width = `${active.offsetWidth}px`;
  };

  const openTab = (tabId, { pushHash = true, focusTab = false, silent = false } = {}) => {
    const target = VALID_TABS.includes(tabId) ? tabId : 'image';

    for (const btn of buttons) {
      const isCurrent = btn.dataset.tab === target;
      btn.classList.toggle('on', isCurrent);
      btn.setAttribute('aria-selected', String(isCurrent));
      btn.setAttribute('tabindex', isCurrent ? '0' : '-1');
      if (isCurrent && focusTab) btn.focus();
    }

    for (const panel of panels) {
      const isCurrent = panel.dataset.panel === target;
      panel.classList.toggle('on', isCurrent);
      panel.hidden = !isCurrent;
    }

    moveIndicator();
    setActiveTabState(target);

    if (pushHash && location.hash !== `#${target}`) {
      history.replaceState(null, '', `#${target}`);
    }

    if (!silent) {
      onTabSelected?.(target);
    }
  };

  nav.addEventListener('click', (e) => {
    const btn = e.target.closest('button[role="tab"]');
    if (btn) openTab(btn.dataset.tab);
  });

  nav.addEventListener('keydown', (e) => {
    const currentIndex = buttons.findIndex((b) => b === document.activeElement);
    if (currentIndex === -1) return;

    let nextIndex = -1;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = buttons.length - 1;

    if (nextIndex >= 0) {
      e.preventDefault();
      openTab(buttons[nextIndex].dataset.tab, { focusTab: true });
    }
  });

  window.addEventListener('resize', moveIndicator, { passive: true });
  window.addEventListener('hashchange', () => {
    const hash = location.hash.slice(1);
    if (VALID_TABS.includes(hash)) openTab(hash, { pushHash: false });
  });

  if (document.fonts?.ready) {
    document.fonts.ready.then(moveIndicator);
  }

  const initial = location.hash.slice(1);
  openTab(VALID_TABS.includes(initial) ? initial : 'image', { pushHash: false, silent: true });
  requestAnimationFrame(moveIndicator);

  return { openTab, moveIndicator };
}
