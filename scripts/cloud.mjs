#!/usr/bin/env node
// クラウドのセッションでだけ働く hook。手元では何もしない(手元は PC 共通の検査が受け持つ)。
//   node scripts/cloud.mjs setup   SessionStart: 検査に要る依存を .venv に入れる
//   node scripts/cloud.mjs stop    Stop: 変更があれば scripts/check.py を走らせ、失敗したら続行させる
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (command, args) => spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const python = '.venv/bin/python';

function setup() {
  if (existsSync(resolve(cwd, python))) return 0;
  const ok = run('python3', ['-m', 'venv', '.venv']).status === 0
    && run(python, ['-m', 'pip', 'install', '-q', '-r', 'requirements.txt']).status === 0;
  console.log(ok ? '依存を .venv に入れました。検査は .venv/bin/python scripts/check.py' : '依存を入れられませんでした。requirements.txt の導入を確かめてください。');
  return 0;
}

function stop() {
  let input = {};
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    // 入力が読めなくても、検査はする
  }
  if (input.stop_hook_active === true) return 0;
  const dirty = run('git', ['status', '--porcelain']).stdout.trim();
  const ahead = run('git', ['rev-list', '--count', 'origin/main..HEAD']).stdout.trim();
  if (!dirty && (ahead === '' || ahead === '0')) return 0;
  const check = run(python, ['scripts/check.py']);
  if (check.status === 0) return 0;
  console.error(`scripts/check.py が失敗しました。原因を直してから終えてください。直せない事情があるときは、最終報告に書いてください。\n\n${`${check.stdout ?? ''}${check.stderr ?? ''}`.slice(-4000)}`);
  return 2;
}

if (process.env.CLAUDE_CODE_REMOTE === 'true') process.exitCode = process.argv[2] === 'setup' ? setup() : stop();
