(() => {
  const key = 'potok.theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  let choice;
  try { choice = localStorage.getItem(key); } catch { /* Use the system theme. */ }
  if (choice !== 'dark' && choice !== 'light') choice = null;
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  let toggle;
  function apply() {
    const theme = choice || (system.matches ? 'dark' : 'light');
    root.dataset.theme = theme;
    color.content = theme === 'dark' ? '#181b1e' : '#f5f4ef';
    toggle?.setAttribute('aria-checked', String(theme === 'dark'));
  }
  apply();
  system.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.querySelector('.theme-switch');
    apply();
    toggle.addEventListener('click', () => {
      choice = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, choice); } catch { /* Keep the choice for this page. */ }
      apply();
    });
  });
})();
