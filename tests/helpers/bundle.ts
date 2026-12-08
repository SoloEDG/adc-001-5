import { build } from 'esbuild'
import { writeFile, rm } from 'node:fs/promises'

/** Bundle an app module to a temp ESM file so node:test can execute TS/TSX UI code. */
export async function bundleModule(entry: string): Promise<{ load: () => Promise<any>; dispose: () => Promise<void> }> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    packages: 'external',
    logLevel: 'silent',
  })
  const target = new URL(`../../.bundle-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`, import.meta.url)
  await writeFile(target, result.outputFiles[0].text)
  return {
    load: () => import(target.href),
    dispose: () => rm(target, { force: true }),
  }
}
