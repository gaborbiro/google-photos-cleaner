// Draws the release dashboard (releases.html). What it says comes from releases.mjs.
import { dashboard, readFacts } from './releases.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, text, look) => {
  const made = document.createElement(tag);
  if (text) made.textContent = text;
  if (look) made.className = look;
  return made;
};
const link = ({ text, url }) => { const a = el('a', text); a.href = url; return a; };
const date = (at) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function drawStore(store) {
  const row = el('section', '', 'store');
  const left = el('div');
  left.append(el('h2', store.name), el('div', store.live, 'v'), el('p', 'What users get now', 'soft'));
  const steps = el('ol');
  for (const step of store.steps) {
    const item = el('li', '', step.look);
    item.append(el('b', step.name), step.text);
    steps.append(item);
  }
  const right = el('div');
  right.append(steps, ...store.notes.map((note) => el('p', note)), ...store.links.map(link));
  row.append(left, right);
  return row;
}

try {
  const view = dashboard(await readFacts(), new Date(), date);
  $('title').textContent = view.title;
  $('top').classList.toggle('bad', view.bad);
  if (view.detail) $('detail').textContent = `${view.detail} `;
  if (view.url) $('detail').append(link({ text: 'Open the run', url: view.url }));
  $('checked').textContent = view.checked;
  $('stores').replaceChildren(...view.stores.map(drawStore));
  $('next').append(...view.next.map((note) => el('p', note)));
  $('next').hidden = view.next.length === 0;
} catch (error) {
  $('title').textContent = 'The releases could not be read';
  $('detail').textContent = `${error.message} ${error.retryAt ? `Reload after ${date(error.retryAt)}.` : 'Reload to try again.'}`;
}
