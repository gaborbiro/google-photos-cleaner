// `npm run model`: saves the AI model from test1's browser (where the analysis ran) into ~/PhotoCleaner-test/model/,
// so tests can put it into any profile without downloading it (model.mjs). Needed once, and after a change of the
// model's revision (extension/src/app/ai/model.ts) once test1 has analysed with the new one.

import { closeAccount, main, openAccount, pause, say } from './driver.mjs';
import { exportModel, modelFolderReady } from './model.mjs';

async function run() {
  const { browser, base } = await openAccount('test1');
  try {
    const page = await browser.open(`${base}#settings`);
    await pause(3000);
    const saved = await exportModel(page);
    say(`Saved ${saved.files} files (${Math.round(saved.bytes / 1e6)} MB).`);
    if (!modelFolderReady()) throw new Error('The saved model does not match the source revision.');
  } finally {
    await closeAccount(browser, 'test1');
  }
}

await main(run, 'The AI model is saved.');
