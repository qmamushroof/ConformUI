import { resolve } from 'node:path';
import { expect, test } from './fixtures';
import { createProject, SAMPLE } from './projects-helpers';

// The first press on "Extract contract" after the design upload starts the extraction (no silent no-op, no second press).

const DESIGN = resolve(SAMPLE, 'design-desktop.png');
const EXTRACT = {
  requirements: [
    {
      category: 'presence',
      statement: 'The Start free action is present',
      condition: 'A link with the text Start free is visible',
      checkKind: 'presence',
      box_2d: [380, 80, 460, 240],
      matchHint: { tag: 'a', text: 'Start free' },
      primary: true,
    },
  ],
};

test('uploading a design and pressing Extract contract once extracts and shows the contract', async ({
  page,
  fake,
  fakeCalls,
}) => {
  await fake({ status: 'available+image', outputs: { 'extract-contract': EXTRACT } });
  await createProject(page, 'First click');
  await page.locator('#captures input[type=file]').first().setInputFiles(DESIGN);
  await expect(page.getByText('Desktop design', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Extract contract' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Contract v1/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('The Start free action is present').first()).toBeAttached();
  await expect(page.getByText('No requirements yet')).toHaveCount(0);
  const sent = (await fakeCalls()).filter((c) => (c as { task: string }).task === 'extract-contract').length;
  expect(sent).toBeGreaterThan(0);

  // Back and forward do not start a second extraction.
  await page.goBack();
  await page.goForward();
  await expect(page.getByRole('heading', { level: 1, name: /^Contract v1/ })).toBeVisible();
  expect((await fakeCalls()).filter((c) => (c as { task: string }).task === 'extract-contract')).toHaveLength(sent);
});
