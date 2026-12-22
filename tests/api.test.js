const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// Isolated test env (never reads real secrets)
process.env.JWT_ACCESS_SECRET = 'test_access_secret_for_unit_tests_only';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_for_unit_tests_only';
process.env.JWT_EXPIRES_IN = '15m';
process.env.JWT_REFRESH_EXPIRES_IN = '7d';
process.env.CORS_ORIGINS = 'http://localhost:3000,http://localhost:5173';
process.env.AUTH_RATE_LIMIT_MAX = '200';
process.env.AI_RATE_LIMIT_MAX = '200';

const root = path.resolve(__dirname, '..');
const dbModulePath = require.resolve(path.join(root, 'src', 'config', 'db.js'));

const queryLog = [];
let mockQuery = async () => ({ rows: [] });

const mockClient = {
  query: async (text, params) => {
    const clean = String(text).trim().replace(/\s+/g, ' ');
    queryLog.push({ text: clean, params });
    return mockQuery(clean, params);
  },
  release: () => {},
};

require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: {
    query: async (text, params) => {
      const clean = String(text).trim().replace(/\s+/g, ' ');
      queryLog.push({ text: clean, params });
      return mockQuery(clean, params);
    },
    pool: { connect: async () => mockClient },
    runSchemaMigrations: async () => {},
    ensureSchema: async () => {},
  },
};

const app = require(path.join(root, 'src', 'server.js'));

let server;
let baseUrl;

const makeToken = (role, id = '1') =>
  jwt.sign(
    { id, name: 'Tester', username: 'tester', email: 't@weariq.test', role },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );

const sendRequest = (method, urlPath, { body, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const url = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch (_) {
            json = data;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

const authHeader = (role, id = '1') => ({
  Authorization: `Bearer ${makeToken(role, id)}`,
});

const defaultUserLookup = (text, params) => {
  if (text.includes('SELECT id, nama_lengkap, username, email, role, is_active FROM users WHERE id = $1')) {
    const id = String(params[0]);
    if (id === '1') {
      return { rows: [{ id: 1, nama_lengkap: 'Owner Test', username: 'owner', email: 'owner@test.local', role: 'OWNER', is_active: true }] };
    }
    if (id === '2') {
      return { rows: [{ id: 2, nama_lengkap: 'Kasir Test', username: 'kasir', email: 'kasir@test.local', role: 'KASIR', is_active: true }] };
    }
    if (id === '3') {
      return { rows: [{ id: 3, nama_lengkap: 'Nonaktif', username: 'off', email: 'off@test.local', role: 'KASIR', is_active: false }] };
    }
  }
  return null;
};

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test.beforeEach(() => {
  queryLog.length = 0;
  mockQuery = async (text, params) => defaultUserLookup(text, params) || { rows: [] };
});

test('GET / mempertahankan kontrak health check lama', async () => {
  const res = await sendRequest('GET', '/');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'online');
  assert.equal(res.body.app, 'WearIQ POS REST API Backend');
  assert.equal(res.body.version, '1.0.0');
  assert.ok(res.body.timestamp);
});

test('SRV-01: GET /health mengembalikan 200 saat DB sehat dan 503 saat gagal tanpa bocor detail', async () => {
  mockQuery = async (text) => {
    if (text === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
    return { rows: [] };
  };
  let res = await sendRequest('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.database, 'ok');

  mockQuery = async (text) => {
    if (text === 'SELECT 1') throw new Error('ECONNREFUSED secret-db-host:5432');
    return { rows: [] };
  };
  res = await sendRequest('GET', '/health');
  assert.equal(res.status, 503);
  assert.equal(res.body.status, 'error');
  assert.equal(res.body.database, 'error');
  assert.ok(!JSON.stringify(res.body).includes('secret-db-host'));
});

test('SEC-08: CORS mengizinkan request tanpa Origin & allowlist, menolak origin asing', async () => {
  const noOrigin = await sendRequest('GET', '/');
  assert.equal(noOrigin.status, 200);

  const allowed = await sendRequest('GET', '/', {
    headers: { Origin: 'http://localhost:3000' },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:3000');

  const blocked = await sendRequest('GET', '/', {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.message, 'Origin tidak diizinkan oleh kebijakan CORS.');
});

test('SEC-01: POST /api/auth/register memaksa role KASIR walau body mengirim OWNER', async () => {
  let insertedRole = null;
  mockQuery = async (text, params) => {
    if (text.includes('SELECT id FROM users WHERE LOWER(email)')) return { rows: [] };
    if (text.includes('INSERT INTO users')) {
      insertedRole = params[4];
      return {
        rows: [{
          id: 50,
          nama_lengkap: params[0],
          username: params[1],
          email: params[2],
          role: params[4],
          is_active: true,
        }],
      };
    }
    return { rows: [] };
  };

  const res = await sendRequest('POST', '/api/auth/register', {
    body: {
      nama_lengkap: 'Calon Kasir',
      username: 'calonkasir',
      email: 'calon@weariq.test',
      password: 'password123',
      role: 'OWNER',
    },
  });

  assert.equal(res.status, 201);
  assert.equal(insertedRole, 'KASIR');
  assert.equal(res.body.user.role, 'KASIR');
  assert.ok(res.body.access_token);
  assert.ok(res.body.refresh_token);
});

test('SEC-04: POST /api/auth/login menolak plain-text password yang sama dengan password_hash', async () => {
  mockQuery = async (text) => {
    if (text.includes('SELECT * FROM users WHERE LOWER(email)')) {
      return {
        rows: [{
          id: 1,
          nama_lengkap: 'Legacy User',
          username: 'legacy',
          email: 'legacy@weariq.test',
          password_hash: 'plain-text-password',
          role: 'OWNER',
          is_active: true,
        }],
      };
    }
    return { rows: [] };
  };

  const res = await sendRequest('POST', '/api/auth/login', {
    body: { email: 'legacy@weariq.test', password: 'plain-text-password' },
  });
  assert.equal(res.status, 401);
});

test('SEC-03: login gagal 500 bila JWT secret kosong (tanpa fallback hardcoded)', async () => {
  const prevAccess = process.env.JWT_ACCESS_SECRET;
  const prevRefresh = process.env.JWT_REFRESH_SECRET;
  process.env.JWT_ACCESS_SECRET = '';
  process.env.JWT_REFRESH_SECRET = '';

  try {
    const hash = await bcrypt.hash('secret123', 4);
    mockQuery = async () => ({
      rows: [{ id: 1, email: 'a@b.com', password_hash: hash, role: 'OWNER', is_active: true }],
    });
    const res = await sendRequest('POST', '/api/auth/login', {
      body: { email: 'a@b.com', password: 'secret123' },
    });
    assert.equal(res.status, 500);
  } finally {
    process.env.JWT_ACCESS_SECRET = prevAccess;
    process.env.JWT_REFRESH_SECRET = prevRefresh;
  }
});

test('SEC-05: verifyToken menolak akun nonaktif dengan HTTP 403', async () => {
  const res = await sendRequest('GET', '/api/categories', {
    headers: authHeader('KASIR', '3'),
  });
  assert.equal(res.status, 403);
});

test('RBAC: KASIR ditolak 403 pada route khusus OWNER termasuk alias', async () => {
  const headers = authHeader('KASIR', '2');
  const checks = [
    ['GET', '/api/users'],
    ['POST', '/api/products'],
    ['POST', '/api/products/variants'],
    ['PATCH', '/api/products/variants/1/restock'],
    ['GET', '/api/transactions/export'],
    ['DELETE', '/api/transactions/1'],
    ['GET', '/api/ai-insights'],
    ['GET', '/api/ai'],
  ];

  for (const [method, urlPath] of checks) {
    const res = await sendRequest(method, urlPath, { headers });
    assert.equal(res.status, 403, `Expected 403 for KASIR on ${method} ${urlPath}, got ${res.status}`);
  }
});

test('VAL-01, VAL-02, VAL-05: body kosong, ID non-numerik, dan kategori spasi kosong mengembalikan 400', async () => {
  const ownerHeaders = authHeader('OWNER', '1');

  assert.equal((await sendRequest('POST', '/api/auth/login')).status, 400);
  assert.equal((await sendRequest('POST', '/api/categories', { headers: ownerHeaders })).status, 400);
  assert.equal((await sendRequest('PUT', '/api/categories/1', { headers: ownerHeaders, body: { name: '   ' } })).status, 400);

  for (const [method, urlPath] of [
    ['PUT', '/api/categories/abc'],
    ['PUT', '/api/products/abc'],
    ['PUT', '/api/transactions/abc'],
    ['PUT', '/api/users/abc'],
    ['GET', '/api/ai-insights/abc'],
  ]) {
    const res = await sendRequest(method, urlPath, { headers: ownerHeaders, body: {} });
    assert.equal(res.status, 400, `Expected 400 on ${method} ${urlPath}, got ${res.status}`);
  }
});

test('SEC-02: checkout menghitung ulang di server dan menolak qty/pembayaran tidak valid', async () => {
  const kasirHeaders = authHeader('KASIR', '2');

  assert.equal(
    (await sendRequest('POST', '/api/transactions', {
      headers: kasirHeaders,
      body: { items: [{ variant_id: 1, quantity: 0 }] },
    })).status,
    400
  );
  assert.equal(
    (await sendRequest('POST', '/api/transactions', {
      headers: kasirHeaders,
      body: { items: [{ variant_id: 1, quantity: 1.5 }] },
    })).status,
    400
  );

  mockQuery = async (text, params) => {
    const u = defaultUserLookup(text, params);
    if (u) return u;
    if (text.includes('FROM product_variants WHERE id = $1 FOR UPDATE')) {
      return { rows: [{ id: 1, nama_produk: 'Kaos', harga_jual: '50000.00', stok: 10, is_active: true }] };
    }
    if (text.includes('AS max_seq')) return { rows: [{ max_seq: 0 }] };
    if (text.includes('INSERT INTO transactions')) {
      return {
        rows: [{
          id: 11,
          kode_invoice: params[0],
          user_id: params[1],
          nama_pelanggan: params[2],
          total_item: params[3],
          total_harga: params[4],
          metode_pembayaran: params[5],
          uang_bayar: params[6],
          kembalian: params[7],
          catatan: params[8],
          created_at: '2026-12-23T00:00:00.000Z',
        }],
      };
    }
    return { rows: [] };
  };

  // Underpaid TUNAI ditolak
  const underpaid = await sendRequest('POST', '/api/transactions', {
    headers: kasirHeaders,
    body: { payment_method: 'TUNAI', amount_paid: 1000, items: [{ variant_id: 1, quantity: 1 }] },
  });
  assert.equal(underpaid.status, 400);

  // Spoofed values diabaikan & duplicate variant digabung
  const ok = await sendRequest('POST', '/api/transactions', {
    headers: kasirHeaders,
    body: {
      cashier_id: 999,
      invoice_number: 'INV-FAKE-999',
      total_amount: 1,
      amount_paid: 150000,
      change: 99999,
      payment_method: 'TUNAI',
      items: [
        { variant_id: 1, quantity: 1, unit_price: 1 },
        { variant_id: 1, quantity: 1, unit_price: 1 },
      ],
    },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.cashier_id, '2');
  assert.equal(ok.body.total_amount, 100000);
  assert.equal(ok.body.amount_paid, 150000);
  assert.equal(ok.body.change, 50000);
  assert.match(ok.body.invoice_number, /^INV-\d{8}-001$/);
});

test('PRF-01: GET /api/transactions dengan 0 baris tidak menjalankan query ke-2', async () => {
  const res = await sendRequest('GET', '/api/transactions', {
    headers: authHeader('OWNER', '1'),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, []);
  const txQueries = queryLog.filter((q) => !q.text.includes('FROM users WHERE id = $1'));
  assert.equal(txQueries.length, 1);
  assert.ok(!txQueries[0].text.includes('transaction_items'));
});
