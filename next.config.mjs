/** @type {import('next').NextConfig} */
const nextConfig = {
    experimental: {
        // For a non-GET, non-HEAD request the proxy matches, Next.js holds a copy of its body up to this
        // size, waits for the whole upload before routing it on, and silently truncates the rest. No matched route reads a body: every route that
        // accepts one is left out of the proxy matcher (src/proxy.ts) and reads its own body against its
        // limit. This cap only bounds the memory a stray body to a page or GET-only route can take.
        proxyClientMaxBodySize: 64 * 1024,
    },
};

export default nextConfig;
