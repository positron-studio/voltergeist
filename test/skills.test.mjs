// The skills' front matter must parse as YAML: an unquoted description with ": " in it breaks GitHub and the loaders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../.claude/skills/', import.meta.url);
for (const name of readdirSync(dir)) {
  test(`${name}: front matter has a name and a quoted description`, () => {
    const fm = readFileSync(new URL(`${name}/SKILL.md`, dir), 'utf8').split('---')[1];
    assert.match(fm, new RegExp(`^name: ${name}$`, 'm'));
    const d = fm.match(/^description: (.*)$/m)?.[1];
    assert.ok(d, 'a description line');
    assert.ok(/^'.*'$/.test(d) || /^".*"$/.test(d) || !/: /.test(d), `quote it, it holds ": ": ${d.slice(0, 60)}`);
  });
}
