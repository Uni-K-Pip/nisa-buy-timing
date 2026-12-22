#!/usr/bin/env node
// クラウドのセッションでだけ働く hook。手元では何もしない(手元は PC 共通の検査が受け持つ)。
//   node scripts/cloud.mjs setup   SessionStart: 検査に要る依存を .venv に入れる
//   node scripts/cloud.mjs stop    Stop: 変更があれば scripts/check.py を走らせ、失敗したら続行させる
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 時間の上限は、合計が hook の 300 秒に収まるように分ける。hook ごと打ち切られると、差し戻せない。
const run = (cwd, command, args, seconds = 20) =>
  spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: seconds * 1000 });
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
  // 別のリポジトリで作業しているときに、そちらの .venv や検査に触れない。
  return top.status === 0 && existsSync(join(top.stdout.trim(), 'scripts', 'cloud.mjs')) ? top.stdout.trim() : own;
}

const VENV = '.venv/bin/python';
const FAILED = '依存を入れられませんでした。';

function setup(root) {
  // 導入が最後まで終わったときの requirements.txt を控える。途中で失敗した環境は、次に入れ直す。
  const ready = join(root, '.venv', 'installed.txt');
  const wanted = read(join(root, 'requirements.txt'));
  if (!wanted || read(ready) === wanted) return '';
  // CI と同じ 3.13 を優先する。無ければ、ある版で作り、違いを知らせる。
  const python = ['python3.13', 'python3'].find((name) => run(root, name, ['--version']).status === 0);
  const ok = python
    && run(root, python, ['-m', 'venv', '.venv'], 40).status === 0
    && run(root, VENV, ['-m', 'pip', 'install', '-q', '-r', 'requirements.txt'], 120).status === 0;
  if (!ok) return `${FAILED}requirements.txt の導入を確かめてください。`;
  writeFileSync(ready, wanted);
  const version = run(root, VENV, ['--version']).stdout.trim();
  return `依存を .venv に入れました(${version}${version.includes(' 3.13') ? '' : '。CI は 3.13'})。検査は ${VENV} scripts/check.py`;
}

const MAX_BLOCKS = 5;

function stop(root, input) {
  const git = (...args) => run(root, 'git', args);
  const status = git('status', '--porcelain', '--untracked-files=all');
  const ahead = git('rev-list', '--count', 'origin/main..HEAD');
  // 変更なしと言い切れるときだけ飛ばす。origin/main が無くて比べられないときは、検査する。
  if (status.status === 0 && !status.stdout.trim() && ahead.status === 0 && ahead.stdout.trim() === '0') return 0;
  if (!existsSync(join(root, 'scripts', 'check.py'))) {
    console.log(JSON.stringify({ systemMessage: `${root} には scripts/check.py が無いので、作業の終わりの検査をしていません。` }));
    return 0;
  }

  // 依存の宣言を途中で変えたときや、新しい作業ツリーに移ったときも、そろえてから検査する。
  const note = setup(root);
  const check = run(root, existsSync(join(root, VENV)) ? VENV : 'python3', ['scripts/check.py'], 80);
  const memo = resolve(root, git('rev-parse', '--git-path', 'cloud-check-blocks').stdout.trim() || '.venv/cloud-check-blocks');
  if (check.status === 0) {
    rmSync(memo, { force: true });
    if (note.startsWith(FAILED)) console.log(JSON.stringify({ systemMessage: `検査は通りましたが、依存は宣言どおりではありません。${note}` }));
    return 0;
  }
  // 直らないまま止め続けないように、差し戻しは続けて 5 回まで。
  const blocks = input.stop_hook_active === true ? Number(read(memo)) || 0 : 0;
  const output = `${note}\n${check.stdout ?? ''}${check.stderr ?? ''}${check.error?.message ?? ''}`.trim().slice(-4000);
  if (blocks >= MAX_BLOCKS) {
    console.log(JSON.stringify({ systemMessage: `scripts/check.py が失敗したままです。結果を確かめてください。\n\n${output}` }));
    return 0;
  }
  writeFileSync(memo, String(blocks + 1));
  console.error(`scripts/check.py が失敗しました。原因を直してから終えてください。直せない事情があるときは、最終報告に書いてください。\n\n${output}`);
  return 2;
}

if (process.env.CLAUDE_CODE_REMOTE === 'true') {
  const input = readInput();
  const root = workingTree(input);
  if (process.argv[2] === 'setup') {
    const note = setup(root);
    if (note) console.log(note);
  } else {
    process.exitCode = stop(root, input);
  }
}
