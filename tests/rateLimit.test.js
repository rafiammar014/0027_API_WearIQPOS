const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');

process.env.JWT_ACCESS_SECRET = 'test_rl_access_secret';
process.env.JWT_REFRESH_SECRET = 'test_rl_refresh_secret';
process.env.AUTH_RATE_LIMIT_MAX = '2';
process.env.AI_RATE_LIMIT_MAX = '2';

const root = path.resolve(__dirname, '..');
const dbModulePath = require.resolve(path.join(root, 'src', 'config', 'db.js'));

require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {
    query: async (text) => {
      if (String(text).includes('SELECT id, nama_lengkap, username, email, role, is_active FROM users WHERE id = $1')) {
        return { rows: [{ id: 1, nama_lengkap: 'Owner', username: 'owner', email: 'o@t.id', role: 'OWNER', is_active: true }] };
      }
      return { rows: [] };
    },
    pool: { connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }) },
    runSchemaMigrations: async () => {},
    ensureSchema: async () => {},
  },
};

const app = require(path.join(root, 'src', 'server.js'));

let server;
let baseUrl;

const postJson = (urlPath, body = {}, headers = {}) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const url = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) }));
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SEC-06: authLimiter membatasi request berlebih dengan status 429', async () => {
  const r1 = await postJson('/api/auth/login', {});
  const r2 = await postJson('/api/auth/login', {});
  const r3 = await postJson('/api/auth/login', {});

  assert.equal(r1.status, 400);
  assert.equal(r2.status, 400);
  assert.equal(r3.status, 429);
  assert.ok(r3.headers['ratelimit-limit']);
  assert.match(r3.body.message, /Terlalu banyak percobaan/i);
});

test('SEC-06: aiGenerateLimiter aktif juga pada alias /api/ai/generate', async () => {
  const ownerToken = jwt.sign(
    { id: '1', role: 'OWNER' },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );
  const headers = { Authorization: `Bearer ${ownerToken}` };

  const r1 = await postJson('/api/ai/generate', {}, headers);
  const r2 = await postJson('/api/ai/generate', {}, headers);
  const r3 = await postJson('/api/ai/generate', {}, headers);

  assert.equal(r1.status, 400);
  assert.equal(r2.status, 400);
  assert.equal(r3.status, 429);
  assert.equal(r3.body.success, false);
  assert.equal(r3.body.data, null);
});
