require('dotenv').config();

const TYPES = ['RESTOCK_PREDICTION', 'BESTSELLER_TREND', 'REVENUE_SUMMARY'];
const PROVIDERS = ['AUTO', 'GEMINI_1', 'GEMINI_2', 'OPENAI'];

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
];

const clean = (text) =>
  String(text || '')
    .replace(/```[\s\S]*?```/g, (v) => v.replace(/```/g, ''))
    .replace(/\*\*/g, '')
    .replace(/###?/g, '')
    .replace(/\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const config = {
  GEMINI_1: {
    key: 'GEMINI_API_KEY',
    model: (process.env.GEMINI_MODEL || 'gemini-3.5-flash').trim(),
    url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
  },
  GEMINI_2: {
    key: 'GEMINI_API_KEY_2',
    model: (process.env.GEMINI_MODEL_2 || 'gemini-3.6-flash').trim(),
    url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
  },
  OPENAI: {
    key: 'OPENAI_API_KEY',
    model: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
    url: () => 'https://api.openai.com/v1/chat/completions',
  },
};

const promptFor = (type, data) =>
  `Anda adalah analis bisnis toko pakaian WearIQ POS. Buat analisis Bahasa Indonesia tipe ${type} berdasarkan data 30 hari berikut:\n${JSON.stringify(data, null, 2)}\nGunakan penomoran dan subjudul biasa tanpa markdown, simbol bintang, pagar, backtick, atau dekorasi. Sebutkan nama produk, SKU, ukuran, warna, serta angka konkret. Berikan temuan, risiko, dan rekomendasi Owner.`;

async function callSingleModel(name, model, apiKey, type, data) {
  const agent = config[name];
  const prompt = promptFor(type, data);
  const headers = { 'Content-Type': 'application/json' };
  let body;

  if (name === 'OPENAI') {
    headers.Authorization = `Bearer ${apiKey}`;
    body = {
      model,
      messages: [
        { role: 'system', content: 'Anda adalah analis bisnis WearIQ POS.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.4,
    };
  } else {
    headers['X-goog-api-key'] = apiKey;
    body = { contents: [{ parts: [{ text: prompt }] }] };
  }

  const response = await fetch(agent.url(model), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(22000),
  });

  const raw = await response.text();
  if (!response.ok) {
    console.error(`[AI] ${name} (${model}) HTTP ${response.status}:`, raw);
    const err = new Error(`HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }

  let json;
  try {
    json = JSON.parse(raw);
  } catch (_) {
    throw new Error('respons bukan JSON');
  }

  const text =
    name === 'OPENAI'
      ? json.choices?.[0]?.message?.content
      : json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n');

  const cleaned = clean(text);
  if (!cleaned) throw new Error('hasil kosong');
  return { text: cleaned, providerUsed: name, modelUsed: model };
}

async function callAgent(name, type, data) {
  const agent = config[name];
  const apiKey = (process.env[agent.key] || '').trim();
  if (!apiKey) throw new Error(`${agent.key} belum dikonfigurasi.`);

  if (name === 'OPENAI') {
    return callSingleModel(name, agent.model, apiKey, type, data);
  }

  // Untuk agent Gemini, coba model utama terlebih dahulu, lalu fallback jika 503/404/timeout
  const modelsToTry = [agent.model, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== agent.model)];
  let lastError;

  for (const model of modelsToTry) {
    try {
      return await callSingleModel(name, model, apiKey, type, data);
    } catch (error) {
      lastError = error;
      const isRetryable =
        error.status === 503 ||
        error.status === 404 ||
        error.status === 429 ||
        error.name === 'TimeoutError' ||
        error.name === 'AbortError';

      if (!isRetryable) {
        throw error;
      }
      console.warn(`[AI] ${name} model ${model} gagal (${error.message}), mencoba model cadangan...`);
    }
  }

  throw lastError || new Error(`Semua model ${name} gagal`);
}

async function generateStoreInsight(type, contextData, provider = 'AUTO') {
  if (!TYPES.includes(type)) throw new Error('Tipe insight tidak valid.');
  if (!PROVIDERS.includes(provider)) throw new Error('Provider AI tidak valid.');

  const names = provider === 'AUTO' ? ['GEMINI_1', 'GEMINI_2', 'OPENAI'] : [provider];
  const failures = [];

  for (const name of names) {
    if (!process.env[config[name].key]?.trim()) {
      failures.push(`${name}: API key kosong`);
      if (provider !== 'AUTO') break;
      continue;
    }
    try {
      const result = await callAgent(name, type, contextData);
      console.log(`[AI] Sukses menghasilkan analisis via ${result.providerUsed} (${result.modelUsed})`);
      return result;
    } catch (error) {
      failures.push(`${name}: ${error.message}`);
      console.error(`[AI] ${name} gagal (${error.message}), beralih ke agent berikutnya...`);
    }
  }

  throw new Error(`Seluruh agent AI gagal: ${failures.join('; ')}`);
}

module.exports = { generateStoreInsight, TYPES, PROVIDERS };
