#!/usr/bin/env node
// クラウドのセッションでだけ働く hook。手元では何もしない(手元は PC 共通の検査が受け持つ)。
//   node scripts/cloud.mjs setup   SessionStart: 検査に要る依存を .venv に入れる
//   node scripts/cloud.mjs stop    Stop: 変更があれば scripts/check.py を走らせ、失敗したら続行させる
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = (cwd, command, args) => spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

function readInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {}; // 入力が読めなくても、導入と検査はする
  }
}

// 作業しているツリー。hook のファイルが別のコピーにあっても、入力の cwd の側を検査する。
function workingTree(input) {
  const own = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (typeof input.cwd !== 'string' || !existsSync(input.cwd)) return own;
  const top = run(input.cwd, 'git', ['rev-parse', '--show-toplevel']);
  const tree = top.status === 0 ? top.stdout.trim() : '';
  return tree && existsSync(join(tree, 'scripts', 'check.py')) ? tree : own;
}

function setup(root) {
  // 導入が最後まで終わったときの requirements.txt を控える。途中で失敗した環境は、次に作り直す。
  const ready = join(root, '.venv', 'installed.txt');
  const wanted = read(join(root, 'requirements.txt'));
  if (wanted && read(ready) === wanted) return 0;
  // CI と同じ 3.13 を優先する。無ければ、ある版で作り、違いを知らせる。
  const python = ['python3.13', 'python3'].find((name) => run(root, name, ['--version']).status === 0);
  const venv = '.venv/bin/python';
  const ok = python
    && run(root, python, ['-m', 'venv', '--clear', '.venv']).status === 0
    && run(root, venv, ['-m', 'pip', 'install', '-q', '-r', 'requirements.txt']).status === 0;
  if (!ok) {
    console.log('依存を入れられませんでした。requirements.txt の導入を確かめてください。');
    return 0;
  }
  writeFileSync(ready, wanted);
  const version = run(root, venv, ['--version']).stdout.trim();
  console.log(`依存を .venv に入れました(${version}${version.includes(' 3.13') ? '' : '。CI は 3.13'})。検査は .venv/bin/python scripts/check.py`);
  return 0;
}

function stop(root) {
  const git = (...args) => run(root, 'git', args);
  const status = git('status', '--porcelain');
  const ahead = git('rev-list', '--count', 'origin/main..HEAD');
  // 変更なしと言い切れるときだけ飛ばす。origin/main が無くて比べられないときは、検査する。
  if (status.status === 0 && !status.stdout.trim() && ahead.status === 0 && ahead.stdout.trim() === '0') return 0;

  const check = run(root, existsSync(join(root, '.venv/bin/python')) ? '.venv/bin/python' : 'python3', ['scripts/check.py']);
  if (check.status === 0) return 0;

  // 直した後は、続行中でももう一度検査する。前の失敗から何も変わっていなければ、止め続けない。
  const state = createHash('sha256')
    .update([git('rev-parse', 'HEAD').stdout, status.stdout, git('diff', 'HEAD').stdout].join('\0'))
    .digest('hex');
  const memo = resolve(root, git('rev-parse', '--git-path', 'cloud-check-failed').stdout.trim() || '.venv/cloud-check-failed');
  if (read(memo) === state) return 0;
  writeFileSync(memo, state);
  console.error(`scripts/check.py が失敗しました。原因を直してから終えてください。直せない事情があるときは、最終報告に書いてください。\n\n${`${check.stdout ?? ''}${check.stderr ?? ''}`.slice(-4000)}`);
  return 2;
}

if (process.env.CLAUDE_CODE_REMOTE === 'true') {
  const root = workingTree(readInput());
  process.exitCode = process.argv[2] === 'setup' ? setup(root) : stop(root);
}
