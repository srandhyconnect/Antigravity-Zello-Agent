import { spawn } from 'node:child_process';

const bunBin = process.execPath;

const apiProc = spawn(bunBin, ['--watch', 'src/server/index.ts'], {
  stdio: 'inherit',
  env: { ...process.env }
});

const webProc = spawn(bunBin, ['x', 'vite', '--config', 'vite.config.ts'], {
  stdio: 'inherit',
  env: { ...process.env }
});

function cleanup() {
  apiProc.kill('SIGTERM');
  webProc.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

apiProc.on('exit', (code) => {
  if (code && code !== 0) {
    webProc.kill('SIGTERM');
    process.exit(code);
  }
});

webProc.on('exit', (code) => {
  if (code && code !== 0) {
    apiProc.kill('SIGTERM');
    process.exit(code);
  }
});
