/**
 * ConverCat Mascot Controller.
 * Reacts cleanly to application states:
 * idle | greeting | selected | processing | success | error | waiting
 * Uses CSS animations and RAF-throttled eye tracking with zero layout thrashing.
 */

import { rafThrottle } from '../core/utils.js';

export const MascotMood = Object.freeze({
  IDLE: 'idle',
  GREETING: 'greeting',
  SELECTED: 'selected',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  ERROR: 'error',
  WAITING: 'waiting',
});

const PET_PHRASES = [
  'Miau! 🐾',
  'Tudo roda 100% no seu navegador 🔒',
  'Pode arrastar vários arquivos de uma vez!',
  'Ronrom… qualidade máxima ativada!',
  'Quer juntar fotos em PDF? Terceira aba 📄',
  'Vídeos e GIFs sem mandar nada pra nuvem 🎬',
  'Cuidado: converter arquivos vicia 😼',
];

export class MascotController {
  constructor() {
    this.el = document.getElementById('mascot');
    this.svg = document.getElementById('cat');
    this.bubble = document.getElementById('bubble');
    this.pupils = this.svg ? [...this.svg.querySelectorAll('.pupil, .shine')] : [];
    this._bubbleTimer = null;
    this._moodTimer = null;
    this._reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this._mood = MascotMood.IDLE;

    if (this.el) {
      this._bindInteractions();
      this.setMood(MascotMood.GREETING, 'Miau! Solte seus arquivos aqui 🐾', 4500);
    }
  }

  _bindInteractions() {
    const pet = () => {
      this.el.classList.remove('pet');
      void this.el.offsetWidth;
      this.el.classList.add('pet');
      const phrase = PET_PHRASES[Math.floor(Math.random() * PET_PHRASES.length)];
      this.setMood(MascotMood.SUCCESS, phrase, 1800);
    };

    this.el.addEventListener('click', pet);
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pet();
      }
    });

    if (!this._reducedMotion && this.svg && this.pupils.length > 0) {
      const updateEyes = rafThrottle((clientX, clientY) => {
        if (document.hidden) return;
        const rect = this.svg.getBoundingClientRect();
        if (rect.width === 0) return;
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.48;
        const dx = clientX - cx;
        const dy = clientY - cy;
        const dist = Math.hypot(dx, dy) || 1;
        const radius = Math.min(1, dist / 320) * 5;
        const transform = `translate(${((dx / dist) * radius).toFixed(1)}px, ${((dy / dist) * radius).toFixed(1)}px)`;
        for (const p of this.pupils) {
          p.style.transform = transform;
        }
      });

      window.addEventListener(
        'pointermove',
        (e) => {
          if (e.pointerType !== 'touch') updateEyes(e.clientX, e.clientY);
        },
        { passive: true }
      );
    }
  }

  say(text, durationMs = 3400) {
    if (!this.bubble) return;
    this.bubble.textContent = text;
    this.bubble.classList.remove('hide');
    clearTimeout(this._bubbleTimer);
    if (durationMs > 0) {
      this._bubbleTimer = setTimeout(() => {
        this.bubble.classList.add('hide');
      }, durationMs);
    }
  }

  /**
   * Transition mascot mood with optional speech bubble and auto-return to idle.
   * @param {string} mood
   * @param {string} [speech]
   * @param {number} [revertMs]
   */
  setMood(mood, speech = '', revertMs = 0) {
    if (!this.el) return;
    clearTimeout(this._moodTimer);
    this._mood = mood;
    this.el.dataset.mood = mood;

    if (speech) {
      this.say(speech, revertMs > 0 ? Math.max(revertMs, 2600) : 3400);
    }

    if (revertMs > 0) {
      this._moodTimer = setTimeout(() => {
        if (this._mood === mood) {
          this._mood = MascotMood.IDLE;
          this.el.dataset.mood = MascotMood.IDLE;
        }
      }, revertMs);
    }
  }
}
