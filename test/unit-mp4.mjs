// Verificador de MP4 contra arquivos reais gerados com ffmpeg.  node test/unit-mp4.mjs
import { verifyRecording } from '../js/mp4check.js';
import { execSync } from 'node:child_process'; import { readFileSync } from 'node:fs';
const d = '/tmp/claude-0/s/822448632389/scratchpad/', src = new URL('../media/sintetico.mp4', import.meta.url).pathname;
const mk = (n, a) => { execSync(`ffmpeg -loglevel error -y -i ${src} -t 3 ${a} ${d}${n}`); return new Blob([readFileSync(d + n)]); };
const t = async (n, b, want) => { const r = await verifyRecording(b, 'mp4'); console.log((r.ok === want ? 'PASS ' : 'FAIL ') + n, JSON.stringify(r)); if (r.ok !== want) process.exitCode = 1; };
await t('H.264+AAC ok', mk('a.mp4', '-c copy'), true);
await t('fragmentado (como MediaRecorder)', mk('f.mp4', '-c copy -movflags frag_keyframe+empty_moov'), true);
await t('sem áudio', mk('na.mp4', '-c copy -an'), false);
await t('sem vídeo', mk('nv.mp4', '-c copy -vn'), false);
await t('VP9+Opus em mp4', mk('v.mp4', '-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus'), false);
await t('vazio', new Blob([]), false);
await t('truncado', new Blob([readFileSync(d + 'a.mp4').subarray(0, 3000)]), false);
await t('lixo renomeado', new Blob([new Uint8Array(5000).fill(7)]), false);
