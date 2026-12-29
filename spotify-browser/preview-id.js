// No clipboard permission or background access. Copy only this extension's public ID.
const ru = document.documentElement.lang === 'ru';
const copy = document.querySelector('#copy-id');
const hint = document.querySelector('#id-hint');
copy.addEventListener('click', async () => {
  const id = chrome.runtime.id;
  try {
    await navigator.clipboard.writeText(id);
    hint.textContent = ru ? 'В Preview нажмите «Вставить ID», проверьте ID и получите код.'
                          : 'In Preview, click Paste ID, check the ID and get a code.';
  } catch {
    hint.textContent = ru ? 'Скопируйте ID вручную.' : 'Copy the ID manually.';
  }
  hint.textContent += ' ' + id;
});

const code = document.querySelector('#code');
const submit = document.querySelector('#pair button');
const original = submit.textContent;
code.addEventListener('input', () => {
  submit.textContent = code.value.trim().startsWith('preview:')
    ? (ru ? 'Связать Preview' : 'Link Preview') : original;
});
document.querySelector('#pair').addEventListener('submit', () => { submit.textContent = original; });
