import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const desktopBuild = process.env.JOBS_FINDER_DESKTOP_BUILD === '1';

const nextConfig: NextConfig = {
  /**
   * @jobs-finder/database ships uncompiled TypeScript — its package.json "main" points
   * straight at src/index.ts — so Next has to put it through its own compiler the way it
   * does app code. Without this the build fails on the first `import ... from
   * '@jobs-finder/database'` with a syntax error inside node_modules.
   */
  transpilePackages: ['@jobs-finder/database'],
  /**
   * Prisma's client and the pg driver resolve files at runtime and are Node-only. Bundling
   * them into the server output breaks those lookups; left external they stay ordinary
   * requires.
   */
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'pg'],
  async redirects() {
    return [
      { source: '/jobs', destination: '/', permanent: false },
      { source: '/analytics', destination: '/', permanent: false },
    ];
  },
  // CV uploads go through a server action: 5 MB PDF plus multipart overhead.
  experimental: { serverActions: { bodySizeLimit: '6mb' } },
  /**
   * Only the packaging build (apps/desktop) asks for a self-contained server. The tracing root is the workspace root so
   * the files of the sibling packages land inside the standalone folder.
   */
  ...(desktopBuild
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
      }
    : {}),
};

export default nextConfig;
