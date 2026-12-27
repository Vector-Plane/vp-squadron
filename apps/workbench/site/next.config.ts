import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  basePath: "/vp-squadron",
  outputFileTracingRoot: process.cwd(),
  trailingSlash: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  experimental: { cpus: 2, useTypeScriptCli: false },
};

export default config;
