import { spawn } from 'node:child_process';
import type { ChildEnv } from '../../src/launch-env';

export function runNode(args: readonly string[], cwd: string, env: ChildEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...args], { cwd, env, stdio: 'inherit', shell: false });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`node ${args.join(' ')} exited with ${code}`)),
    );
  });
}
