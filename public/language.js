const url = new URL(location.href);
const choice = url.searchParams.get('lang');
if (choice === 'en' || choice === 'ru') localStorage.setItem('potok.language', choice);
const language = localStorage.getItem('potok.language') || (navigator.language.startsWith('ru') ? 'ru' : 'en');
const path = language === 'en' ? '/en.html' : '/';
if (location.pathname !== path) {
  url.pathname = path;
  location.replace(url);
} else {
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.createElement('a');
    const next = language === 'en' ? 'ru' : 'en';
    button.textContent = next === 'ru' ? 'Русский' : 'English';
    button.lang = next;
    button.href = '?lang=' + next;
    button.onclick = event => {
      event.preventDefault();
      const target = new URL(location.href);
      target.searchParams.set('lang', next);
      target.pathname = next === 'en' ? '/en.html' : '/';
      location.assign(target);
    };
    const slot = document.querySelector('.language-switch');
    if (slot) {
      slot.textContent = button.textContent;
      slot.lang = next;
      slot.href = button.href;
      slot.onclick = button.onclick;
    }
  });
}
