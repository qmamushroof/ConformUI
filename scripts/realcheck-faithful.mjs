// Renders tests/fixtures/realcheck/{a,b}/design.html at 1440x900, runs the DOM snippet and writes
// faithful-snapshot.json and faithful.png: the page a perfectly faithful implementation would produce.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(import.meta.dirname, '..');
const snippet = readFileSync(join(root, 'src/features/dom-snippet/snippet.js'), 'utf8');
const browser = await chromium.launch();
try {
  for (const set of ['a', 'b']) {
    const dir = join(root, 'tests/fixtures/realcheck', set);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      window.copy = (s) => {
        window.__copied = s;
      };
    });
    await page.clock.setFixedTime('2026-01-01T00:00:00.000Z');
    await page.goto(pathToFileURL(join(dir, 'design.html')).href);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(dir, 'faithful.png') });
    await page.addScriptTag({ content: snippet });
    const json = await page.evaluate(() => window.__copied);
    writeFileSync(join(dir, 'faithful-snapshot.json'), JSON.stringify(JSON.parse(json), null, 1));
    await page.close();
  }
} finally {
  await browser.close();
}
