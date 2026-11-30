import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const collections = ["futuristic", "lisp", "nes", "piano", "robot", "sfx", "standard", "woodland"];

const entries = collections.map((collection) => {
  const bytes = readFileSync(join(root, "sound", collection, "Move.mp3"));
  return `    ${JSON.stringify(collection)}: "${bytes.toString("base64")}",`;
});

const content = `// Generated from sound/<collection>/Move.mp3 by scripts/generate-tick-sound.mjs. Do not edit by hand.
//
// The intermission metronome is embedded so it never depends on resource
// resolution, the local sound server or a network fetch.

const TICK_SOUND_BASE64: Record<string, string> = {
${entries.join("\n")}
};

export function getTickSoundBase64(collection: string): string | null {
    return TICK_SOUND_BASE64[collection] ?? TICK_SOUND_BASE64.standard ?? null;
}

export function getTickSoundDataUrl(collection: string): string | null {
    const base64 = getTickSoundBase64(collection);
    return base64 ? \`data:audio/mpeg;base64,\${base64}\` : null;
}

export function getTickSoundBytes(collection: string): Uint8Array | null {
    const base64 = getTickSoundBase64(collection);
    if (!base64) {
        return null;
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}
`;

writeFileSync(join(root, "src/utils/tickSound.ts"), content);
console.log(`Wrote src/utils/tickSound.ts (${collections.length} collections)`);
