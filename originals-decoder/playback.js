import decode, {decoder} from "./decode-aac.js";
import {createFile} from "./mp4box/dist/mp4box.all.js";

// Fragmented MP4 carries its sample offsets in moof boxes.
export async function decodeM4a(buffer) {
    const file = createFile();
    buffer.fileStart = 0;
    file.appendBuffer(buffer);
    file.flush();
    const track = file.getInfo().audioTracks.find(t => t.codec.startsWith("mp4a.40."));
    if (!track) return decode(buffer);
    const media = file.getTrackById(track.id);
    const entry = media.mdia.minf.stbl.stsd.entries[0];
    const asc = entry.esds?.esd?.descs?.find(d => d.tag === 4)?.descs?.find(d => d.tag === 5)?.data;
    if (!asc) return decode(buffer);
    const frames = media.samples.map(({offset, size}) => new Uint8Array(buffer, offset, size));
    const aac = await decoder({asc});
    try {
        return aac.decode(frames);
    } finally {
        aac.free();
    }
}

export function asWave({channelData, sampleRate}) {
    const channels = channelData.length;
    const samples = channelData[0]?.length;
    if (!samples || !sampleRate) throw Error("Декодер вернул пустую запись");
    const pcm = new Int16Array(samples * channels);
    for (let ch = 0; ch < channels; ch++) {
        const input = channelData[ch];
        for (let i = 0; i < samples; i++) {
            const v = Math.max(-1, Math.min(1, input[i]));
            pcm[i * channels + ch] = Math.round(v * (v < 0 ? 32768 : 32767));
        }
    }
    const header = new ArrayBuffer(44);
    const view = new DataView(header);
    function tag(offset, text) {
        new Uint8Array(header, offset, 4).set(new TextEncoder().encode(text));
    }
    tag(0, "RIFF");
    view.setUint32(4, 36 + pcm.byteLength, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    tag(36, "data");
    view.setUint32(40, pcm.byteLength, true);
    return new Blob([header, pcm], {type: "audio/wav"});
}
