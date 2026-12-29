import { $, appUrl, deleteQuiz, forgetQuiz, h, post, region, rememberQuiz, savedQuizzes, showError } from './common.js';

$('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
$('join').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('code').value;
  if (code.length !== 4) return showError(e.target, 'The code is four letters.');
  location.href = `${appUrl}${code}`;
});

$('create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { code, hostKey, title, error } = await post(`${appUrl}api/quizzes`, { title: $('title').value });
  if (error) return showError(e.target, error);
  rememberQuiz({ code, hostKey, title });
  location.href = `${appUrl}host/${code}#${hostKey}`;
});

// ---- quizzes this browser runs ----

function renderSaved() {
  const list = savedQuizzes();
  $('saved').hidden = !list.length;
  region($('saved-list'), list, () => list.map((quiz) => h('li', {},
    h('a', { class: 'name', href: `${appUrl}host/${quiz.code}#${quiz.hostKey}` }, quiz.title, h('small', {}, `Code ${quiz.code}`)),
    h('button', { class: 'btn quiet', type: 'button', 'aria-label': `Delete ${quiz.title}`, onclick: () => remove(quiz) }, 'Delete'))));
}

async function remove(quiz) {
  const { error, cancelled } = await deleteQuiz(quiz);
  if (cancelled) return;
  showError($('saved'), error);
  renderSaved();
}

// Drops any that have expired or been deleted elsewhere. If the server cannot
// be reached they all stay.
async function refreshSaved() {
  renderSaved();
  const list = savedQuizzes();
  if (!list.length) return;
  const { running } = await post(`${appUrl}api/quizzes/running`, { quizzes: list.map(({ code, hostKey }) => ({ code, hostKey })) });
  if (!running) return;
  for (const quiz of list) if (!running.includes(quiz.code)) forgetQuiz(quiz);
  renderSaved();
}

addEventListener('pageshow', refreshSaved); // also runs on coming back with the back button
addEventListener('storage', renderSaved); // another tab made or deleted one
