import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";
import { readFile } from "@tauri-apps/plugin-fs";
import { platform } from "@tauri-apps/plugin-os";
import { getDefaultStore } from "jotai";
import { commands } from "@/bindings/generated";
import { soundCollectionAtom, soundVolumeAtom } from "@/state/atoms";
import { getTickSoundBytes, getTickSoundDataUrl } from "@/utils/tickSound";

const POOL_SIZE = 5;
const audioPool = Array.from({ length: POOL_SIZE }, () => new Audio());
let poolIndex = 0;

// Dedicated pool for the intermission metronome. Created at module load (like
// the move-sound pool) and reused with `src` reassigned per beat, which is the
// mechanism that is known to work in this WebKit build.
const TICK_POOL_SIZE = 5;
const tickAudioPool = Array.from({ length: TICK_POOL_SIZE }, () => new Audio());
let tickPoolIndex = 0;
const TICK_RESOLUTION_MS = 20;

let soundServerPort: number | null = null;
const soundUrlCache = new Map<string, string>();

function isLinux(): boolean {
    try {
        return platform() === "linux";
    } catch {
        return false;
    }
}

let lastTime = 0;

async function getSoundServerPort(): Promise<number> {
    if (soundServerPort !== null) {
        return soundServerPort;
    }
    const result = await commands.getSoundServerPort();
    if (result.status === "ok") {
        soundServerPort = result.data;
        return soundServerPort;
    }
    throw new Error("Failed to get sound server port");
}

export function playSound(capture: boolean, check: boolean) {
    // only play at most 1 sound every 75ms
    const now = Date.now();
    if (now - lastTime < 75) {
        return;
    }
    lastTime = now;

    const store = getDefaultStore();
    const collection = store.get(soundCollectionAtom);
    const volume = store.get(soundVolumeAtom);

    let type = "Move";
    if (capture) {
        type = "Capture";
    }
    if (collection !== "standard" && check) {
        type = "Check";
    }

    const cacheKey = `${collection}/${type}`;

    const playWithUrl = (url: string) => {
        const player = audioPool[poolIndex];
        poolIndex = (poolIndex + 1) % POOL_SIZE;

        player.src = url;
        player.volume = volume;
        player.play().catch((e) => console.error("Audio playback error:", e));
    };

    if (isLinux()) {
        getSoundServerPort()
            .then((port) => {
                const url = `http://127.0.0.1:${port}/${collection}/${type}.mp3`;
                playWithUrl(url);
            })
            .catch(() => {
                // fails if Tauri APIs are unavailable (e.g., in tests)
            });
    } else {
        const path = `sound/${collection}/${type}.mp3`;

        if (soundUrlCache.has(cacheKey)) {
            playWithUrl(soundUrlCache.get(cacheKey)!);
            return;
        }
        resolveResource(path)
            .then((filePath) => {
                const assetUrl = convertFileSrc(filePath);
                soundUrlCache.set(cacheKey, assetUrl);

                playWithUrl(assetUrl);
            })
            .catch(() => {
                // fails if Tauri APIs are unavailable (e.g., in tests)
            });
    }
}

/* ------------------------------------------------------------------------- *
 * Intermission metronome
 *
 * The move sound is reused as the tick, but unlike `playSound` the tick is
 * preloaded, decoded once and scheduled ahead of time on the Web Audio clock.
 * That makes the interval independent of HTTP/file/decode latency, so beats
 * stay evenly spaced for any BPM.
 * ------------------------------------------------------------------------- */

const TICK_TYPE = "Move";

let tickAudioContext: AudioContext | null = null;
let tickUnlockInstalled = false;
const tickBufferCache = new Map<string, Promise<AudioBuffer | null>>();

function getTickAudioContext(): AudioContext | null {
    if (tickAudioContext) {
        return tickAudioContext;
    }
    if (typeof window === "undefined") {
        return null;
    }
    try {
        const Context =
            window.AudioContext ??
            (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Context) {
            return null;
        }
        tickAudioContext = new Context();
    } catch {
        tickAudioContext = null;
        return null;
    }
    return tickAudioContext;
}

/**
 * Autoplay policies only allow resuming an AudioContext from inside a user
 * gesture. Install this at module load so the first click/keypress unlocks the
 * metronome long before any intermission starts.
 */
function installTickUnlock(): void {
    if (tickUnlockInstalled || typeof window === "undefined") {
        return;
    }
    tickUnlockInstalled = true;

    const unlock = () => {
        const context = getTickAudioContext();
        if (!context) {
            return;
        }
        void context
            .resume()
            .then(() => {
                if (context.state === "running") {
                    window.removeEventListener("pointerdown", unlock, true);
                    window.removeEventListener("keydown", unlock, true);
                }
            })
            .catch(() => undefined);
    };

    window.addEventListener("pointerdown", unlock, { capture: true, passive: true });
    window.addEventListener("keydown", unlock, { capture: true });
}

installTickUnlock();

async function resolveSoundUrl(collection: string, type: string): Promise<string> {
    const cacheKey = `${collection}/${type}`;
    const cached = soundUrlCache.get(cacheKey);
    if (cached) {
        return cached;
    }

    const url = isLinux()
        ? `http://127.0.0.1:${await getSoundServerPort()}/${collection}/${type}.mp3`
        : convertFileSrc(await resolveResource(`sound/${collection}/${type}.mp3`));

    soundUrlCache.set(cacheKey, url);
    return url;
}

async function loadSoundBytes(collection: string, type: string): Promise<Uint8Array | null> {
    // Prefer reading the bundled resource directly: it needs no HTTP round
    // trip and avoids cross-origin restrictions on the local sound server.
    try {
        const path = await resolveResource(`sound/${collection}/${type}.mp3`);
        return await readFile(path);
    } catch {
        // Resource reads can be unavailable (missing capability, tests, ...).
    }

    try {
        const response = await fetch(await resolveSoundUrl(collection, type));
        if (response.ok) {
            return new Uint8Array(await response.arrayBuffer());
        }
    } catch {
        // Fetching the sound outside Tauri fails; the caller falls back.
    }

    return null;
}

async function loadTickBuffer(collection: string): Promise<AudioBuffer | null> {
    const cacheKey = `${collection}/${TICK_TYPE}`;
    const cached = tickBufferCache.get(cacheKey);
    if (cached) {
        return cached;
    }

    const pending = (async () => {
        const context = getTickAudioContext();
        if (!context) {
            return null;
        }
        const bytes =
            getTickSoundBytes(collection) ?? (await loadSoundBytes(collection, TICK_TYPE));
        if (!bytes) {
            return null;
        }
        try {
            return await context.decodeAudioData(new Uint8Array(bytes).buffer as ArrayBuffer);
        } catch {
            return null;
        }
    })();

    tickBufferCache.set(cacheKey, pending);
    return pending;
}

/**
 * Warms the audio context and decodes the tick sound. Safe to call during the
 * intermission intro: failures simply make the ticker fall back to elements.
 */
export async function prepareTick(): Promise<boolean> {
    const collection = getDefaultStore().get(soundCollectionAtom);
    const context = getTickAudioContext();
    if (context && context.state === "suspended") {
        try {
            await context.resume();
        } catch {
            // Needs a user gesture; the unlock listener handles it.
        }
    }
    const buffer = await loadTickBuffer(collection);
    if (!buffer) {
        console.warn(`[tick] failed to load tick buffer for collection "${collection}"`);
    }
    return Boolean(context && buffer);
}

export type TickTickerStop = () => void;

/**
 * Starts the intermission metronome.
 *
 * Beats happen at `startPerfMs + leadMs + n * intervalMs` on the
 * `performance.now()` timeline. The returned stop function must be called when
 * the intermission leaves the main phase.
 */
export function startTickTicker(args: {
    startPerfMs: number;
    intervalMs: number;
    leadMs?: number;
    /** Hard upper bound; guards against a ticker leaking after unmount. */
    maxDurationMs?: number;
}): TickTickerStop {
    const store = getDefaultStore();
    const collection = store.get(soundCollectionAtom);
    const intervalMs =
        Number.isFinite(args.intervalMs) && args.intervalMs > 0
            ? Math.max(10, args.intervalMs)
            : 60_000 / 90;
    const anchorPerfMs = args.startPerfMs + (args.leadMs ?? 0);
    const audioContext = getTickAudioContext();

    let stopped = false;
    let nextBeat = 0;
    let scheduleTimer: ReturnType<typeof setInterval> | null = null;
    let elementTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    const sources = new Set<AudioBufferSourceNode>();

    const beatPerfMs = (beat: number) => anchorPerfMs + beat * intervalMs;

    const getVolume = () => {
        const value = store.get(soundVolumeAtom);
        return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
    };

    let beats = 0;
    let bufferLoaded = false;
    let usingElements = false;
    const emitDebug = () => {
        if (beats === 1 || beats % 10 === 0) {
            console.warn(
                `[tick] ctx=${audioContext?.state ?? "none"} buf=${bufferLoaded ? 1 : 0} path=${usingElements ? "element" : "audio"} beats=${beats}`,
            );
        }
    };

    const stop = () => {
        if (stopped) {
            return;
        }
        stopped = true;
        if (scheduleTimer) {
            clearInterval(scheduleTimer);
            scheduleTimer = null;
        }
        if (elementTimer) {
            clearTimeout(elementTimer);
            elementTimer = null;
        }
        if (maxTimer) {
            clearTimeout(maxTimer);
            maxTimer = null;
        }
        for (const source of sources) {
            try {
                source.stop();
            } catch {
                // Already stopped.
            }
            try {
                source.disconnect();
            } catch {
                // Already disconnected.
            }
        }
        sources.clear();
        for (const player of tickAudioPool) {
            try {
                player.pause();
            } catch {
                // Ignore elements that failed to load.
            }
        }
    };

    if (Number.isFinite(args.maxDurationMs) && (args.maxDurationMs ?? 0) > 0) {
        // Never let a leaked ticker outlive the intermission it belongs to.
        maxTimer = setTimeout(stop, (args.maxDurationMs ?? 0) + 250);
    }

    const playAudioBeat = (context: AudioContext, buffer: AudioBuffer, when: number) => {
        try {
            const source = context.createBufferSource();
            source.buffer = buffer;
            const gain = context.createGain();
            gain.gain.value = getVolume();
            source.connect(gain);
            gain.connect(context.destination);
            source.start(when);
            sources.add(source);
            source.onended = () => {
                sources.delete(source);
                try {
                    source.disconnect();
                } catch {
                    // Already disconnected.
                }
                try {
                    gain.disconnect();
                } catch {
                    // Already disconnected.
                }
            };
            beats += 1;
            emitDebug();
        } catch (error) {
            console.warn("[tick] beat failed", {
                when,
                duration: buffer.duration,
                length: buffer.length,
                sampleRate: context.sampleRate,
                currentTime: context.currentTime,
                state: context.state,
                volume: getVolume(),
                error: String(error),
            });
        }
    };

    const scheduleAudio = (context: AudioContext, buffer: AudioBuffer) => {
        usingElements = false;
        bufferLoaded = true;
        emitDebug();
        console.warn("[tick] web audio scheduler", {
            state: context.state,
            sampleRate: context.sampleRate,
            duration: buffer.duration,
            length: buffer.length,
            volume: getVolume(),
        });
        const LOOKAHEAD_MS = 300;
        const run = () => {
            if (stopped || context.state !== "running") {
                return;
            }
            const nowPerf = performance.now();
            const nowAudio = context.currentTime;
            while (!stopped) {
                const targetPerf = beatPerfMs(nextBeat);
                if (targetPerf > nowPerf + LOOKAHEAD_MS) {
                    break;
                }
                nextBeat += 1;
                if (targetPerf < nowPerf - 30) {
                    // Missed while the window was hidden or the context was
                    // suspended: skip instead of firing a burst.
                    continue;
                }
                const when = nowAudio + Math.max(0, (targetPerf - nowPerf) / 1000);
                playAudioBeat(context, buffer, when);
            }
        };
        run();
        scheduleTimer = setInterval(run, 25);
    };

    const scheduleElement = async (): Promise<boolean> => {
        if (stopped) {
            return false;
        }
        usingElements = true;
        bufferLoaded = false;
        emitDebug();
        // Prefer the sound-server URL used by the (working) move sounds; the
        // embedded data URL is only a fallback.
        let url: string | null = null;
        try {
            url = await resolveSoundUrl(collection, TICK_TYPE);
        } catch {
            url = null;
        }
        if (!url) {
            url = getTickSoundDataUrl(collection);
        }
        if (stopped || !url) {
            return false;
        }
        const tickUrl = url;

        // A setInterval anchored to the intermission anchor avoids the
        // "late timer -> skip -> catch-up burst" behaviour of a setTimeout
        // chain: it plays at most one beat per tick and resyncs if the thread
        // was blocked.
        const tick = () => {
            if (stopped) {
                return;
            }
            const nowPerf = performance.now();
            if (beatPerfMs(nextBeat) > nowPerf) {
                return;
            }
            const player = tickAudioPool[tickPoolIndex];
            tickPoolIndex = (tickPoolIndex + 1) % TICK_POOL_SIZE;
            player.src = tickUrl;
            player.volume = getVolume();
            void player.play().catch(() => undefined);
            beats += 1;
            emitDebug();
            nextBeat += 1;
            if (beatPerfMs(nextBeat) < nowPerf - intervalMs) {
                nextBeat = Math.max(nextBeat, Math.ceil((nowPerf - anchorPerfMs) / intervalMs));
            }
        };
        scheduleTimer = setInterval(tick, TICK_RESOLUTION_MS);
        return true;
    };

    void (async () => {
        // Prefer the media-element pool: it is the same mechanism as the move
        // sounds and uses the normal output route. Web Audio is only a fallback
        // because its sink can be mis-routed in this WebKit build.
        const elementStarted = await scheduleElement();
        if (stopped || elementStarted) {
            return;
        }

        const buffer = await loadTickBuffer(collection);
        if (stopped) {
            return;
        }
        if (audioContext && buffer) {
            if (audioContext.state === "suspended") {
                try {
                    await audioContext.resume();
                } catch {
                    // Needs a user gesture.
                }
            }
            if (stopped) {
                return;
            }
            if (audioContext.state === "running") {
                scheduleAudio(audioContext, buffer);
                return;
            }
        }
        console.warn("[tick] both element and Web Audio paths failed", {
            context: audioContext?.state,
            buffer: Boolean(buffer),
        });
    })();

    return stop;
}
