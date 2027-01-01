import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { appPaths, runPaths } from '../lib/paths.mjs';

const app = path.resolve('/x/sample-app');

test('app paths all sit under store/', () => {
  const p = appPaths(app);
  const at = (...parts) => path.join(app, 'store', ...parts);
  assert.equal(p.store, at());
  assert.equal(p.profile, at('profile.json'));
  assert.equal(p.scenes, at('scenes.json'));
  assert.equal(p.listing, at('listing'));
  assert.equal(p.library, at('library'));
  assert.equal(p.libraryManifest, at('library', 'library.json'));
  assert.equal(p.research, at('research'));
  assert.equal(p.learnings, at('learnings'));
  assert.equal(p.legal, at('legal'));
  assert.equal(p.runs, at('runs'));
});

test('run paths all sit under store/runs/<id>/', () => {
  const p = runPaths(app, '2027-01-01-a');
  const at = (...parts) => path.join(app, 'store', 'runs', '2027-01-01-a', ...parts);
  assert.equal(p.dir, at());
  assert.equal(p.run, at('run.json'));
  assert.equal(p.notes, at('notes.txt'));
  assert.equal(p.shotlist, at('shotlist.json'));
  assert.equal(p.shootDir, at('shoot'));
  assert.equal(p.shoot, at('shoot', 'shoot.json'));
  assert.equal(p.edit, at('edit.json'));
  assert.equal(p.decisions, at('decisions.json'));
  assert.equal(p.readinessReport, at('readiness.md'));
  assert.equal(p.readiness, at('readiness.json'));
  assert.equal(p.validation, at('validation.json'));
  assert.equal(p.answers, at('forms', 'answers.json'));
  assert.equal(p.stops, at('browser', 'stops.jsonl'));
});

test('a run id that could leave the runs folder is refused', () => {
  for (const id of ['..', '../x', '2027-01-01-a/..', '', undefined]) {
    assert.throws(() => runPaths(app, id), /run id/);
  }
});
