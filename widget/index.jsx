import React from 'react';
import { createRoot } from 'react-dom/client';
import Assistant from './Assistant.jsx';
import '@patternfly/react-core/dist/styles/base.css';
import '@patternfly/chatbot/dist/css/main.css';
import './widget.css';

const host = document.getElementById('assistant-root');
if (host && !host.shadowRoot) {
  const shadow = host.attachShadow({ mode: 'open' });
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/__assistant/assets/widget.css';
  const mount = document.createElement('div');
  const root = document.documentElement;
  function syncTheme() {
    for (const mode of ['dark', 'high-contrast', 'glass', 'felt']) {
      const name = 'pf-v6-theme-' + mode;
      const enabled = root.classList.contains(name);
      host.classList.toggle(name, enabled);
      mount.classList.toggle(name, enabled);
    }
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(root, { attributes: true, attributeFilter: ['class'] });
  stylesheet.addEventListener('load', () => createRoot(mount).render(<Assistant />), { once: true });
  shadow.append(stylesheet, mount);
}
