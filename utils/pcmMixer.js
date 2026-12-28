const { Readable } = require('stream');
const prism = require('prism-media');

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
const SAMPLE_FRAME_BYTES = CHANNELS * BYTES_PER_SAMPLE; // 4 bytes (L+R int16 pair)
const SAMPLES_PER_FRAME = 960; // 20ms at 48 kHz
const FRAME_BYTES = SAMPLES_PER_FRAME * SAMPLE_FRAME_BYTES; // 3840 bytes

const INPUT_HIGH_WATER = FRAME_BYTES * 8; // 30720 bytes (~160ms)
const INPUT_LOW_WATER = FRAME_BYTES * 4; // 15360 bytes (~80ms)
const COALESCE_MS = 12;

class PcmMixer extends Readable {
    constructor({ outputMode = 'opus', volume = 1.0 } = {}) {
        const mode = outputMode === 'pcm' ? 'pcm' : 'opus';
        if (mode === 'opus') {
            super({ objectMode: true, highWaterMark: 2 });
        } else {
            super({ highWaterMark: FRAME_BYTES });
        }
        this._outputMode = mode;
        this._opusEncoder = mode === 'opus'
            ? new prism.opus.Encoder({ rate: SAMPLE_RATE, channels: CHANNELS, frameSize: SAMPLES_PER_FRAME })
            : null;
        this._masterGain = 1.0;
        if (volume !== 1.0) {
            this.setMasterVolumeLogarithmic(volume);
        }
        this._inputs = new Map();
        this._reading = false;
        this._finishing = false;
        this._ended = false;
        this._coalesceTimer = null;
    }

    setMasterVolume(gain) {
        const g = Number(gain);
        this._masterGain = Number.isFinite(g) && g >= 0 ? g : 1.0;
    }

    setMasterVolumeLogarithmic(level) {
        const v = Number(level);
        this._masterGain = Number.isFinite(v) && v > 0 ? Math.pow(v, 1.660964) : 0;
    }

    get masterGain() {
        return this._masterGain;
    }

    get isFinishing() {
        return Boolean(this._finishing || this._ended || this.destroyed);
    }

    get activeInputCount() {
        return this._inputs.size;
    }

    addInput(id, sourceStream, { gain = 1.0 } = {}) {
        if (this._ended || this.destroyed) {
            throw new Error('Cannot add input to an ended or destroyed PcmMixer');
        }

        if (this._inputs.has(id)) {
            this.removeInput(id);
        }

        const numericGain = Number.isFinite(gain) ? gain : 1.0;
        let resolveDone;
        let doneResolved = false;

        const done = new Promise((resolve) => {
            resolveDone = (result) => {
                if (doneResolved) return;
                doneResolved = true;
                resolve(result);
            };
        });

        const entry = {
            id,
            source: sourceStream,
            gain: numericGain,
            chunks: [],
            headOffset: 0,
            bufferedBytes: 0,
            bytesReceived: 0,
            started: false,
            ended: false,
            aborted: false,
            paused: false,
            done,
            _resolveDone: resolveDone,
            _detach: null,
        };

        const detachListeners = () => {
            sourceStream.off('data', onData);
            sourceStream.off('end', onSourceEnd);
            sourceStream.off('close', onSourceEnd);
            sourceStream.off('error', onSourceEnd);
        };

        const onData = (chunk) => {
            if (entry.aborted || entry.ended || !chunk || chunk.length === 0) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            entry.started = true;
            entry.bytesReceived += buf.length;
            entry.chunks.push(buf);
            entry.bufferedBytes += buf.length;

            if (!entry.paused && entry.bufferedBytes >= INPUT_HIGH_WATER) {
                entry.paused = true;
                if (typeof sourceStream.pause === 'function') {
                    sourceStream.pause();
                }
            }

            this._pump();
        };

        const onSourceEnd = () => {
            if (entry.ended || entry.aborted) return;
            entry.ended = true;
            detachListeners();

            if (entry.bufferedBytes < SAMPLE_FRAME_BYTES) {
                entry.chunks.length = 0;
                entry.headOffset = 0;
                entry.bufferedBytes = 0;
                if (this._inputs.get(id) === entry) {
                    this._inputs.delete(id);
                }
                entry._resolveDone({ aborted: false, bytesReceived: entry.bytesReceived });
            }

            this._pump();
        };

        entry._detach = detachListeners;

        sourceStream.on('data', onData);
        sourceStream.once('end', onSourceEnd);
        sourceStream.once('close', onSourceEnd);
        sourceStream.once('error', onSourceEnd);

        this._inputs.set(id, entry);

        return {
            id,
            done,
            get bytesReceived() {
                return entry.bytesReceived;
            },
            get bufferedBytes() {
                return entry.bufferedBytes;
            },
            get started() {
                return entry.started;
            },
            abort: () => this.removeInput(id),
        };
    }

    removeInput(id) {
        const entry = this._inputs.get(id);
        if (!entry) return false;

        this._inputs.delete(id);
        entry.aborted = true;
        if (entry._detach) {
            entry._detach();
            entry._detach = null;
        }
        entry.chunks.length = 0;
        entry.headOffset = 0;
        entry.bufferedBytes = 0;
        entry._resolveDone({ aborted: true, bytesReceived: entry.bytesReceived });

        if (this._inputs.size === 0) {
            this._clearCoalesceTimer();
        }

        this._pump();
        return true;
    }

    finish() {
        this._finishing = true;
        if (this._inputs.size === 0 && !this._ended && !this.destroyed) {
            this._clearCoalesceTimer();
            this._ended = true;
            this.push(null);
        } else {
            this._pump();
        }
    }

    _clearCoalesceTimer() {
        if (this._coalesceTimer) {
            clearTimeout(this._coalesceTimer);
            this._coalesceTimer = null;
        }
    }

    _pullBytes(entry, byteCount) {
        if (byteCount <= 0) {
            return Buffer.alloc(FRAME_BYTES);
        }

        const first = entry.chunks[0];
        if (byteCount === FRAME_BYTES && first && (first.length - entry.headOffset) >= FRAME_BYTES) {
            const slice = first.subarray(entry.headOffset, entry.headOffset + FRAME_BYTES);
            entry.headOffset += FRAME_BYTES;
            entry.bufferedBytes -= FRAME_BYTES;
            if (entry.headOffset >= first.length) {
                entry.chunks.shift();
                entry.headOffset = 0;
            }
            return slice;
        }

        const target = Buffer.alloc(FRAME_BYTES);
        let written = 0;
        while (written < byteCount && entry.chunks.length > 0) {
            const head = entry.chunks[0];
            const available = head.length - entry.headOffset;
            const take = Math.min(available, byteCount - written);
            head.copy(target, written, entry.headOffset, entry.headOffset + take);
            written += take;
            entry.headOffset += take;
            entry.bufferedBytes -= take;
            if (entry.headOffset >= head.length) {
                entry.chunks.shift();
                entry.headOffset = 0;
            }
        }
        return target;
    }

    _read() {
        this._reading = true;
        this._pump();
    }

    _pump(forceMix = false) {
        if (!this._reading || this._ended || this.destroyed) return;

        let forceCurrent = forceMix;

        while (this._reading && !this._ended && !this.destroyed) {
            // Sweep out finished entries that have fewer than 4 bytes left
            for (const [id, entry] of this._inputs) {
                if (entry.ended && entry.bufferedBytes < SAMPLE_FRAME_BYTES) {
                    entry.chunks.length = 0;
                    entry.headOffset = 0;
                    entry.bufferedBytes = 0;
                    this._inputs.delete(id);
                    entry._resolveDone({ aborted: false, bytesReceived: entry.bytesReceived });
                }
            }

            if (this._inputs.size === 0) {
                this._clearCoalesceTimer();
                if (this._finishing) {
                    this._ended = true;
                    this.push(null);
                }
                break;
            }

            const ready = [];
            const pendingPartial = [];

            for (const entry of this._inputs.values()) {
                if (entry.bufferedBytes >= FRAME_BYTES || (entry.ended && entry.bufferedBytes >= SAMPLE_FRAME_BYTES)) {
                    ready.push(entry);
                } else if (entry.started && !entry.ended && entry.bufferedBytes > 0) {
                    pendingPartial.push(entry);
                }
            }

            if (ready.length === 0) {
                break;
            }

            if (!forceCurrent && pendingPartial.length > 0) {
                if (!this._coalesceTimer) {
                    this._coalesceTimer = setTimeout(() => {
                        this._coalesceTimer = null;
                        this._pump(true);
                    }, COALESCE_MS);
                }
                break;
            }

            this._clearCoalesceTimer();
            forceCurrent = false;

            const frames = [];
            for (const entry of ready) {
                const pullCount = entry.bufferedBytes >= FRAME_BYTES
                    ? FRAME_BYTES
                    : Math.floor(entry.bufferedBytes / SAMPLE_FRAME_BYTES) * SAMPLE_FRAME_BYTES;

                const buf = this._pullBytes(entry, pullCount);
                frames.push({ buf, gain: entry.gain });

                if (entry.paused && !entry.ended && entry.bufferedBytes <= INPUT_LOW_WATER) {
                    entry.paused = false;
                    if (typeof entry.source.resume === 'function') {
                        entry.source.resume();
                    }
                }

                if (entry.ended && entry.bufferedBytes < SAMPLE_FRAME_BYTES) {
                    entry.chunks.length = 0;
                    entry.headOffset = 0;
                    entry.bufferedBytes = 0;
                    this._inputs.delete(entry.id);
                    entry._resolveDone({ aborted: false, bytesReceived: entry.bytesReceived });
                }
            }

            let out;
            if (frames.length === 1 && frames[0].gain === 1.0 && this._masterGain === 1.0) {
                out = frames[0].buf;
            } else {
                out = Buffer.allocUnsafe(FRAME_BYTES);
                let allUnity = true;
                for (let i = 0; i < frames.length; i++) {
                    if (frames[i].gain !== 1.0) {
                        allUnity = false;
                        break;
                    }
                }
                const masterGain = this._masterGain;
                const applyMaster = masterGain !== 1.0;

                for (let offset = 0; offset < FRAME_BYTES; offset += BYTES_PER_SAMPLE) {
                    let sum = 0;
                    if (allUnity) {
                        for (let i = 0; i < frames.length; i++) {
                            sum += frames[i].buf.readInt16LE(offset);
                        }
                    } else {
                        for (let i = 0; i < frames.length; i++) {
                            sum += Math.round(frames[i].buf.readInt16LE(offset) * frames[i].gain);
                        }
                    }
                    if (applyMaster) {
                        sum = Math.round(sum * masterGain);
                    }
                    if (sum > 32767) sum = 32767;
                    else if (sum < -32768) sum = -32768;
                    out.writeInt16LE(sum, offset);
                }
            }

            let keepGoing;
            if (this._outputMode === 'opus') {
                if (!this._opusEncoder) {
                    this._ended = true;
                    this.push(null);
                    break;
                }
                const packet = this._opusEncoder._encode(out);
                keepGoing = this.push(packet);
            } else {
                keepGoing = this.push(out);
            }
            if (!keepGoing) {
                this._reading = false;
                break;
            }
        }
    }

    _destroy(err, callback) {
        this._clearCoalesceTimer();
        this._ended = true;
        this._reading = false;

        if (this._opusEncoder) {
            try { this._opusEncoder.destroy(); } catch {}
            this._opusEncoder = null;
        }

        for (const entry of this._inputs.values()) {
            entry.aborted = true;
            if (entry._detach) {
                entry._detach();
                entry._detach = null;
            }
            entry.chunks.length = 0;
            entry.headOffset = 0;
            entry.bufferedBytes = 0;
            entry._resolveDone({ aborted: true, bytesReceived: entry.bytesReceived });
        }
        this._inputs.clear();

        callback(err);
    }
}

module.exports = {
    PcmMixer,
    FRAME_BYTES,
    SAMPLE_RATE,
    CHANNELS,
    SAMPLE_FRAME_BYTES,
    SAMPLES_PER_FRAME,
};
