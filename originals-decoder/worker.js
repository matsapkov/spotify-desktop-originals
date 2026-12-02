import {decodeM4a, asWave} from "./playback.js";

self.onmessage = async ({data}) => {
    try {
        self.postMessage({blob: asWave(await decodeM4a(data))});
    } catch (error) {
        self.postMessage({error: error.message});
    }
};
