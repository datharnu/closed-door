// Generates the narration with ElevenLabs: one MP3 per part in out/voice/, plus durations.json.
//   npm run voice          (voice: Bella, as in earlier demo videos; VOICE_ID=... to override)
// Needs ELEVENLABS_API_KEY in tools/video/.env (git-ignored).
import { execFileSync } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { parts } from "./script.mjs";

const key = process.env.ELEVENLABS_API_KEY?.trim();
if (!key) {
  console.error("Put your key in tools/video/.env as ELEVENLABS_API_KEY=...");
  process.exit(1);
}
const voiceId = process.env.VOICE_ID?.trim() || "hpp4J3VqNfWAUOO0d1Us"; // Bella
const out = path.resolve(import.meta.dirname, "out/voice");
await mkdir(out, { recursive: true });

let durations = {};
try {
  const prev = JSON.parse(await readFile(path.join(out, "durations.json"), "utf8"));
  if (prev.voiceId === voiceId) durations = prev.durations;
} catch {}
const only = process.env.ONLY?.split(",").map((x) => x.trim()).filter(Boolean);
for (const p of parts.filter((x) => !only || only.includes(x.id))) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: p.text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } }),
  });
  if (!res.ok) throw new Error(`Voice for ${p.id} failed: ${res.status} ${await res.text()}`);
  const file = path.join(out, `${p.id}.mp3`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  durations[p.id] = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim());
  console.log(`${p.id.padEnd(10)} ${durations[p.id].toFixed(1)}s`);
}
await writeFile(path.join(out, "durations.json"), JSON.stringify({ voiceId, durations }, null, 2));
console.log(`Total narration: ${parts.reduce((a, p) => a + (durations[p.id] ?? 0), 0).toFixed(1)}s`);
