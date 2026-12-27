(() => {
  const storageKey = 'lays-collection.theme';
  const root = document.documentElement;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const lightColor = themeColor.content;

  function applyTheme(theme) {
    root.dataset.theme = theme;
    themeColor.content = theme === 'dark' ? '#201e1b' : lightColor;
  }

  // Restore the palette before the browser paints the page.
  try {
    if (localStorage.getItem(storageKey) === 'dark') applyTheme('dark');
  } catch {
    // The light theme also works when storage is blocked.
  }

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('theme-toggle');
    toggle.setAttribute('aria-checked', String(root.dataset.theme === 'dark'));
    toggle.addEventListener('click', () => {
      const dark = root.dataset.theme !== 'dark';
      const theme = dark ? 'dark' : 'light';
      applyTheme(theme);
      toggle.setAttribute('aria-checked', String(dark));
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // Keep the new theme for this page even if it cannot be saved.
      }
    });
  });
})();
