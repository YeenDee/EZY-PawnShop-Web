const ALLOWED_REFERER_HOSTS = [
  'ezy-pawnshop2006.rainbow-ocean.site',
  'ezy-pawnshop-web.pages.dev',
  'localhost:8000',
  '127.0.0.1:8000'
];

/**
 * Cloudflare Pages Function: /Slip/[file]
 * Serves payment slip images from Cloudflare R2 bucket (SLIP_BUCKET) with strict path validation & security headers
 */
export async function onRequest(context) {
  const { request, env, params } = context;
  const rawName = String(params.file || '').trim();

  // ป้องกัน Hotlinking และการเข้าถึงจากเว็บไซต์ภายนอก (Cross-Site)
  const secFetchSite = request.headers.get('Sec-Fetch-Site') || '';
  if (secFetchSite === 'cross-site') {
    return new Response('Forbidden: Cross-site access is not allowed', { status: 403 });
  }

  const referer = request.headers.get('Referer') || '';
  if (referer) {
    try {
      const refUrl = new URL(referer);
      const reqHost = new URL(request.url).host;
      const customDomain = String((env && env.CUSTOM_DOMAIN) || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      const isAllowed =
        refUrl.host === reqHost ||
        (customDomain && refUrl.host.toLowerCase() === customDomain.toLowerCase()) ||
        ALLOWED_REFERER_HOSTS.some(h => refUrl.host === h) ||
        refUrl.host.endsWith('.pages.dev');
      if (!isAllowed) {
        return new Response('Forbidden: Invalid Referer', { status: 403 });
      }
    } catch (e) {}
  }

  // ป้องกัน Path Traversal และอนุญาตเฉพาะนามสกุลรูปภาพที่ปลอดภัย
  if (!rawName || !/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(rawName)) {
    return new Response('Invalid file name', { status: 400 });
  }

  if (!env.SLIP_BUCKET) {
    return new Response('R2 SLIP_BUCKET not configured', { status: 503 });
  }

  try {
    const objectKey = `Slip/${rawName}`;
    const object = await env.SLIP_BUCKET.get(objectKey);

    if (!object) {
      return new Response('Slip image not found', { status: 404 });
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('Cache-Control', 'private, no-transform, max-age=1800');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'");

    if (rawName.toLowerCase().endsWith('.png')) {
      headers.set('Content-Type', 'image/png');
    } else if (rawName.toLowerCase().endsWith('.webp')) {
      headers.set('Content-Type', 'image/webp');
    } else {
      headers.set('Content-Type', 'image/jpeg');
    }

    return new Response(object.body, { headers });
  } catch (err) {
    console.error('[Slip R2 Get Error]:', err);
    return new Response('Error retrieving slip image', { status: 500 });
  }
}
