// Keep the dashboard's initial load independent of React and PatternFly.
const host = document.getElementById('assistant-root');
if (host && !host.shadowRoot) {
  const shadow = host.attachShadow({ mode: 'open' });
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

  const styles = new CSSStyleSheet();
  styles.replaceSync(`
    .launch {
      position: fixed;
      inset: auto 1rem 1rem auto;
      z-index: 500;
      display: grid;
      place-items: center;
      width: 3rem;
      height: 3rem;
      border: none;
      border-radius: 50%;
      background: var(--pf-t--global--color--brand--default, #06c);
      color: var(--pf-t--global--text--color--on-brand--default, white);
      box-shadow: 0 1px 6px rgb(41 41 41 / 15%);
      cursor: pointer;
    }
    .launch:hover { background: var(--pf-t--global--color--brand--hover, #0052a3); }
    .launch[aria-busy=true] { cursor: progress; }
    .launch span {
      position: absolute;
      right: 100%;
      margin-right: .5rem;
      width: max-content;
      padding: .5rem;
      background: #151515;
      color: white;
      font: 14px system-ui;
    }
  `);
  shadow.adoptedStyleSheets = [styles];
  const button = document.createElement('button');
  button.className = 'launch';
  button.type = 'button';
  button.setAttribute('aria-label', 'Open assistant chat');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 32 32"
    fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
    <rect x="1.1" y="12" width="29.8" height="18" rx="2.2"/>
    <path d="M16 12V7 M9 19v1 M23 19v1 M12 24q4 3 8 0"/>
    <rect x="14" y="1.5" width="4" height="5" rx=".5"/>
  </svg>`;
  const status = document.createElement('span');
  status.role = 'status';
  status.hidden = true;
  button.append(status);
  mount.append(button);
  shadow.append(mount);

  const panelURL = new URL('panel.js', import.meta.url);
  let moduleReady;
  let stylesReady;
  function loadStyles() {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('panel.css', import.meta.url);
    return new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => {
        link.remove();
        stylesReady = undefined;
        reject(new Error('Failed to load chat styles'));
      };
      shadow.prepend(link);
    });
  }

  function loadPanel() {
    stylesReady ??= loadStyles();
    moduleReady ??= import(panelURL.href).catch(error => {
      // Browsers cache failed module imports for the lifetime of the page.
      panelURL.searchParams.set('retry', Date.now());
      moduleReady = undefined;
      throw error;
    });
    return Promise.all([moduleReady, stylesReady]);
  }

  // A speculative failure stays silent. Activation retries the failed asset.
  const preload = () => loadPanel().catch(() => {});
  button.onmouseenter = preload;
  button.onfocus = preload;
  button.onclick = async () => {
    if (button.ariaBusy === 'true') return;
    button.ariaBusy = 'true';
    status.hidden = false;
    status.textContent = 'Loading chat…';
    try {
      const [panel] = await loadPanel();
      panel.mountChat(mount);
    } catch {
      button.ariaBusy = 'false';
      status.textContent = 'Chat failed to load. Click to retry.';
    }
  };
}
