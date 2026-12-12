/**
 * Cloudflare Pages Function: /health
 */
export async function onRequestGet() {
  return new Response(
    JSON.stringify({
      status: 'ok',
      service: 'sleeper-dashboard',
      runtime: 'cloudflare-pages'
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    }
  );
}
