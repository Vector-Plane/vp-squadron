import type { NextConfig } from "next";
const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  productionBrowserSourceMaps: false,
  outputFileTracingRoot: process.cwd(),
  experimental: { cpus: 2, useTypeScriptCli: false },
  poweredByHeader: false,
};
export default config;
