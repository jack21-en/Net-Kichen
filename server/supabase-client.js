/**
 * Env-gated Supabase REST / Auth / Storage client (server-side only).
 * Uses Node.js 22 native fetch — zero external npm dependencies.
 *
 * SECURITY: SUPABASE_SERVICE_ROLE_KEY MUST remain server-side and never be
 * returned in API responses or embedded in frontend HTML/JS.
 */
export function createSupabaseClient() {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');

  function isConfigured() {
    return Boolean(url && serviceKey);
  }

  function status() {
    return {
      configured: isConfigured(),
      hasUrl: Boolean(url),
      hasAnonKey: Boolean(anonKey),
      hasServiceRoleKey: Boolean(serviceKey),
      mode: isConfigured() ? 'supabase' : 'sqlite-local'
    };
  }

  async function request(path, { method = 'GET', body, useServiceRole = true, headers = {} } = {}) {
    if (!isConfigured()) {
      return { ok: false, status: 503, error: 'Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY server-side.' };
    }
    const key = useServiceRole ? serviceKey : (anonKey || serviceKey);
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...headers
      },
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: res.ok, status: res.status, data };
  }

  async function healthCheck() {
    if (!isConfigured()) return { ok: false, mode: 'sqlite-local', reason: 'Not configured' };
    try {
      const r = await request('/rest/v1/subscription_plans?select=id&limit=1', { method: 'GET' });
      return { ok: r.ok, status: r.status, mode: 'supabase' };
    } catch (err) {
      return { ok: false, mode: 'supabase', error: err.message };
    }
  }

  async function uploadStorageObject({ bucket, objectPath, buffer, contentType }) {
    if (!isConfigured()) return { ok: false, error: 'Supabase Storage not configured.' };
    const res = await fetch(`${url}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': contentType || 'application/octet-stream',
        'x-upsert': 'true'
      },
      body: buffer
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      status: res.status,
      data,
      publicUrl: res.ok ? `${url}/storage/v1/object/public/${bucket}/${objectPath}` : null
    };
  }

  return {
    isConfigured,
    status,
    healthCheck,
    request,
    uploadStorageObject,
    restSelect: (table, query = '') => request(`/rest/v1/${encodeURIComponent(table)}${query ? `?${query}` : ''}`),
    restInsert: (table, row) => request(`/rest/v1/${encodeURIComponent(table)}`, {
      method: 'POST',
      body: row,
      headers: { Prefer: 'return=representation' }
    }),
    restRpc: (fnName, args = {}) => request(`/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
      method: 'POST',
      body: args
    })
  };
}
