(() => {
  const key = 'potok.theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  let choice;
  try { choice = localStorage.getItem(key); } catch { /* Use the system theme. */ }
  if (choice !== 'dark' && choice !== 'light') choice = null;
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  let toggle;
  let appearance;
  function setChoice(value) {
    choice = value;
    try {
      if (choice) localStorage.setItem(key, choice);
      else localStorage.removeItem(key);
    } catch { /* Keep the choice for this page. */ }
    apply();
  }
  function apply() {
    const theme = choice || (system.matches ? 'dark' : 'light');
    root.dataset.theme = theme;
    if (appearance) appearance.value = choice || 'system';
    color.content = theme === 'dark' ? '#181b1e' : '#f5f4ef';
    toggle?.setAttribute('aria-checked', String(theme === 'dark'));
  }
  apply();
  system.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.querySelector('.theme-switch');
    appearance = document.querySelector('#appearance');
    appearance.addEventListener('change', () => setChoice(appearance.value === 'system' ? null : appearance.value));
    apply();
    toggle.addEventListener('click', () => {
      setChoice(root.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  });
})();
