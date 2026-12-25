const selected = new URLSearchParams(location.search).get('lang');
if (selected === 'en' || selected === 'ru') localStorage.setItem('language', selected);
const language = localStorage.getItem('language') || (navigator.language.startsWith('ru') ? 'ru' : 'en');
if (language !== document.documentElement.lang) location.replace(language === 'ru' ? 'popup.html' : 'popup.en.html');
