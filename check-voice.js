// Checks the read-aloud voice with each Vaaya key in .env. It never prints the keys.
// Run: node --env-file=.env check-voice.js
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.env.VAAYA_URL || 'https://vaaya.ai/api/llm/v1';
for (const [number, name] of [[1, 'VAAYA_API_KEY'], [2, 'VAAYA_API_KEY_2']]) {
  const key = process.env[name];
  if (!key) { console.log(`Key ${number}: ${name} is not in .env`); continue; }
  const started = Date.now();
  try {
    const res = await fetch(`${base}/audio/speech`, { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'vaaya/free', voice: 'af_heart', input: 'Hello, I am Genie.' }) });
    const type = res.headers.get('content-type') ?? '';
    const data = Buffer.from(await res.arrayBuffer());
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (res.ok && !type.includes('json') && data.length > 200) {
      const file = join(tmpdir(), `genie-voice-${number}.mp3`);
      writeFileSync(file, data);
      console.log(`Key ${number}: OK, ${data.length} bytes of sound in ${seconds}s. Play it:  start "${file}"`);
    } else {
      console.log(`Key ${number}: FAILED, status ${res.status}, type ${type}, after ${seconds}s`);
      console.log(data.toString().slice(0, 300).replaceAll(key, '***'));
    }
  } catch (e) {
    console.log(`Key ${number}: could not connect (${e.message})`);
  }
}
