const form = document.querySelector('#pair');
const field = document.querySelector('#code');
const status = document.querySelector('#status');
const button = form.querySelector('button');
document.querySelector('#youtube').addEventListener('click', async () => {
  if (!field.reportValidity()) return;
  try {
    const granted = await chrome.permissions.request({ origins: ['https://music.youtube.com/*'] });
    if (!granted) throw new Error('Для подключения нужен доступ к music.youtube.com.');
    const result = await chrome.runtime.sendMessage({ type: 'youtube-connect', code: field.value.trim() });
    if (!result?.ok) throw new Error(result?.error || 'Поток не ответил.');
    field.value = '';
    status.textContent = 'Список передан. Вернитесь в Поток.';
  } catch (error) { status.textContent = error.message; }
});
chrome.storage.local.get('youtubeStatus').then(({ youtubeStatus }) => {
  if (youtubeStatus) status.textContent = youtubeStatus;
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'pair', code: field.value.trim() });
    if (result?.preview) {
      field.value = '';
      status.textContent = result.ok ? 'Связь с Preview подтверждена. Аккаунт Spotify не подключён.' : 'Проверьте ID расширения и запросите новый код Preview.';
      return;
    }
    if (!result?.ok) throw new Error(result?.error || 'Поток не ответил.');
    field.value = '';
    status.textContent = 'Расширение связано. Войди в Spotify в этом профиле Chrome и вернись в Поток для проверки.';
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
