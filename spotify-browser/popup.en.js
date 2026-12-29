const form = document.querySelector('#pair');
const field = document.querySelector('#code');
const status = document.querySelector('#status');
const button = form.querySelector('button');
document.querySelector('#youtube').addEventListener('click', async () => {
  if (!field.reportValidity()) return;
  try {
    const granted = await chrome.permissions.request({ origins: ['https://music.youtube.com/*'] });
    if (!granted) throw new Error('To connect you need access to music.youtube.com.');
    const result = await chrome.runtime.sendMessage({ type: 'youtube-connect', code: field.value.trim() });
    if (!result?.ok) throw new Error(result?.error || 'The thread didn’t respond.');
    field.value = '';
    status.textContent = 'The list has been sent. Return to Potok.';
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
      status.textContent = result.ok ? 'Preview linked. No Spotify account connected.' : 'Check the extension ID and request a new Preview code.';
      return;
    }
    if (!result?.ok) throw new Error(result?.error || 'The thread didn’t respond.');
    field.value = '';
    status.textContent = 'The extension is linked. Login to Spotify in this Chrome profile and return to Potok to check.';
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});

document.querySelector('#snapshot').addEventListener('click', async () => {
  const code = field.value.trim();
  if (code.startsWith('snapshot:')) field.value = '';
  const reply = await chrome.runtime.sendMessage({ type: 'preview-rows', code }).catch(() => null);
  status.textContent = reply?.ok ? 'Rows sent. Check coverage in Preview.' : 'Check the open Spotify playlist and import code, or use CSV.';
});
