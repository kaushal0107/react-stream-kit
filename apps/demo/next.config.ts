import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Don't write editor/tooling instruction files into the project on `next dev`.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
