import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'export',  // Static export for serving from FastAPI
  trailingSlash: true,
};

export default nextConfig;
