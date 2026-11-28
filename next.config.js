const { version } = require('./package.json');

// Build-time version info, shown at the bottom of the sidebar. The version is
// package.json's; bump it with `npm version patch|minor|major` per release.
// The commit comes from the host's build environment, when it provides one.
const commit = (
  process.env.VERCEL_GIT_COMMIT_SHA ||
  process.env.RENDER_GIT_COMMIT ||
  ''
).slice(0, 7);

/** @type {import('next').NextConfig} */
module.exports = {
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_APP_COMMIT: commit,
  },
  reactStrictMode: true,
  // better-sqlite3 has native bindings; Next must load it from node_modules
  // at runtime instead of bundling it into the route handler.
  experimental: {
    serverComponentsExternalPackages: ['better-sqlite3'],
  },
};
