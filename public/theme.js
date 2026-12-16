(() => {
  const root = document.documentElement;
  let preference = null;
  try {
    const stored = window.localStorage.getItem('nx5-theme');
    if (stored === 'light' || stored === 'dark') preference = stored;
  } catch { /* A blocked store must not prevent rendering or switching themes. */ }

  function apply(theme) {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#2f2336' : '#ffffff';
    const button = document.getElementById('theme-toggle');
    if (button) {
      button.setAttribute('aria-label', 'Modo oscuro');
      button.setAttribute('aria-pressed', String(theme === 'dark'));
      button.setAttribute('title', theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
    }
  }

  // Dark is the team's default look; light is only an explicit choice.
  apply(preference ?? 'dark');

  function connect() {
    const button = document.getElementById('theme-toggle');
    if (!button) return;
    apply(root.dataset.theme);
    button.addEventListener('click', () => {
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(preference);
      try { window.localStorage.setItem('nx5-theme', preference); } catch { /* Keep the choice in memory. */ }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', connect, { once: true });
  else connect();
})();
