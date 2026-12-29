import { $, appUrl, post, showError } from './common.js';

$('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
$('join').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('code').value;
  if (code.length !== 4) return showError(e.target, 'The code is four letters.');
  location.href = `${appUrl}${code}`;
});

$('create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { code, hostKey, error } = await post(`${appUrl}api/quizzes`, { title: $('title').value });
  if (error) return showError(e.target, error);
  location.href = `${appUrl}host/${code}#${hostKey}`;
});
