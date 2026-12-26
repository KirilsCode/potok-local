const languageMenu = document.querySelector('[data-language-menu]');

if (languageMenu) {
  const button = languageMenu.querySelector('summary');
  languageMenu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !languageMenu.open) return;
    languageMenu.open = false;
    button.focus();
  });
  document.addEventListener('pointerdown', event => {
    if (languageMenu.open && !languageMenu.contains(event.target)) languageMenu.open = false;
  });
  languageMenu.addEventListener('toggle', () => {
    for (const link of languageMenu.querySelectorAll('a')) link.hash = location.hash;
  });
}
