import { expect, test } from 'bun:test'
import { join } from 'node:path'

const CLI = join(import.meta.dir, 'index.ts')

/** Run the CLI; the timeout kills it should it start listening instead of exiting. */
async function run(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    env: { ...process.env, ...env },
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 3000,
  })
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
  return { exitCode, stderr }
}

test('an invalid port is reported with the value given, from the flag or the environment', async () => {
  expect(await run([], { KAKASHI_PORT: 'abc' })).toEqual({ exitCode: 1, stderr: 'Invalid port: abc\n' })
  expect(await run(['--port', '70000'], { KAKASHI_PORT: '9000' })).toEqual({
    exitCode: 1,
    stderr: 'Invalid port: 70000\n',
  })
})
