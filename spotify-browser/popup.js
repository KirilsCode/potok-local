const form = document.querySelector('#pair');
const field = document.querySelector('#code');
const status = document.querySelector('#status');
const button = form.querySelector('button');

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'pair', code: field.value.trim() });
    if (!result?.ok) throw new Error(result?.error || 'Поток не ответил.');
    field.value = '';
    status.textContent = 'Расширение связано. Войди в Spotify в этом профиле Chrome и вернись в Поток для проверки.';
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
