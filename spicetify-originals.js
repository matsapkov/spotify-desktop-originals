/* Spicetify extension for Spotify Desktop. */
(() => {
    const base = "https://raw.githubusercontent.com/fcensor-data/FkCensorData/main/";
    const key = "fk-desktop-playlists-v1";
    const extensionURL = typeof document === "undefined" ? null : document.currentScript?.src;
    const normalize = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/\\([^\p{L}\p{N}\s])/gu, "$1").replace(/\s+/g, " ").trim();

    function makeIndex(manifest, readme) {
        const files = new Map();
        for (const source of manifest.sources) {
            for (const storage of source.tracksStorages ?? []) {
                for (const item of storage.trackIds ?? []) {
                    const id = String(item.id ?? item);
                    const url = new URL("https://" + storage.urlTemplate.replace(/^https?:\/\//, "").replace("%%", id));
                    if (url.hostname === "raw.githubusercontent.com" && /^\/(fcensor-data|Hazzz895)\//i.test(url.pathname))
                        files.set(id, {id, url: url.href, duration: item.durationMs});
                }
            }
        }
        const index = new Map();
        for (const line of readme.split("\n")) {
            const track = line.match(/\[([^\]]+)\]\(https:\/\/music\.yandex\.ru\/track\/(\d+)\)/);
            if (!track || !files.has(track[2])) continue;
            const artists = [...line.matchAll(/\[([^\]]+)\]\(https:\/\/music\.yandex\.ru\/artist\/\d+\)/g)].map(m => normalize(m[1]));
            if (!artists.length) continue;
            const signature = JSON.stringify([normalize(track[1]), artists.sort()]);
            const candidates = index.get(signature) ?? new Map();
            candidates.set(track[2], files.get(track[2]));
            index.set(signature, candidates);
        }
        if (!index.size) throw Error("База не содержит распознанных аудиозамен");
        return index;
    }

    function match(index, track) {
        const artists = (track.artists ?? []).map(a => normalize(a.name)).sort();
        const candidates = index.get(JSON.stringify([normalize(track.name), artists]));
        if (!candidates) return null;
        const duration = track.duration?.milliseconds ?? track.duration_ms;
        const possible = [...candidates.values()].filter(c => !duration || !c.duration || Math.abs(c.duration - duration) <= 4000);
        return possible.length === 1 ? possible[0].url : null;
    }

    if (typeof module !== "undefined" && module.exports && typeof window === "undefined") {
        module.exports = {makeIndex, match};
        return;
    }
    async function read(url) {
        const response = await fetch(url);
        if (!response.ok) throw Error("GitHub: HTTP " + response.status);
        return response.text();
    }

    function decodeInMemory(bytes, signal) {
        return new Promise((resolve, reject) => {
            signal.throwIfAborted();
            const worker = new Worker(new URL("./originals-decoder/worker.js", extensionURL), {type: "module"});
            function finish(callback, value) {
                worker.terminate();
                signal.removeEventListener("abort", cancel);
                callback(value);
            }
            function cancel() { finish(reject, signal.reason); }
            signal.addEventListener("abort", cancel, {once: true});
            worker.onmessage = ({data}) => {
                if (data.error) finish(reject, Error(data.error));
                else finish(resolve, data.blob);
            };
            worker.onerror = event => finish(reject, Error(event.message || "Не удалось запустить декодер"));
            worker.postMessage(bytes, [bytes]);
        });
    }
    function init() {
        const S = window.Spicetify;
        if (!S?.Platform?.PlaylistAPI || !S?.Player || !S?.Menu || !S?.ContextMenu) return setTimeout(init, 500);
        const {PlaylistAPI, RootlistAPI, LibraryAPI} = S.Platform;
        const notify = (message, error = false) => S.showNotification(message, error);
        const load = () => JSON.parse(localStorage.getItem(key) || "{}");
        let busy = false;

        async function collect(uri) {
            const tracks = [];
            for (let offset = 0; ; ) {
                const opts = {offset, limit: 100};
                const page = uri ? await PlaylistAPI.getContents(uri, opts) : await LibraryAPI.getTracks(opts);
                if (!Array.isArray(page.items)) throw Error("Неизвестный формат списка Spotify");
                const items = page.items.map(i => i.track ?? i);
                if (items.some(t => !t.uri)) throw Error("В списке есть недоступная запись без URI");
                tracks.push(...items);
                offset += items.length;
                if (!items.length || (Number.isFinite(page.totalLength) && offset >= page.totalLength)) break;
                if (!Number.isFinite(page.totalLength) && items.length < opts.limit) break;
                if (offset > 100000) throw Error("Не удалось прочитать список постранично");
            }
            return tracks;
        }

        async function build(uri) {
            if (busy) return;
            busy = true;
            let destination;
            try {
                notify("Сверяю треки с базой замен…");
                const [manifest, names, tracks] = await Promise.all([read(base + "list_v2.json"), read(base + "README.md"), collect(uri)]);
                if (!tracks.length) throw Error("Исходный список пуст");
                const index = makeIndex(JSON.parse(manifest), names);
                const replacements = {};
                for (const track of tracks) {
                    const url = match(index, track);
                    if (url) replacements[track.uri] = url;
                }
                const sourceName = uri ? (await PlaylistAPI.getMetadata(uri)).name : "Любимые треки";
                const created = await RootlistAPI.createPlaylist(sourceName + " — без цензуры", {before: "start"});
                destination = typeof created === "string" ? created : created.uri;
                if (!destination) throw Error("Spotify не вернул адрес копии");
                for (let i = 0; i < tracks.length; i += 100) {
                    await PlaylistAPI.add(destination, tracks.slice(i, i + 100).map(t => t.uri), {after: "end"});
                }
                const saved = load();
                saved[destination] = replacements;
                localStorage.setItem(key, JSON.stringify(saved));
                S.Platform.History.push("/playlist/" + destination.split(":").pop());
                notify("Треков: " + tracks.length + ". Найдено замен: " + Object.keys(replacements).length);
            } catch (error) {
                notify((destination ? "Копия создана частично. " : "") + error.message, true);
            } finally { busy = false; }
        }

        new S.Menu.Item("Собрать любимые без цензуры", false, () => build(null)).register();
        new S.ContextMenu.Item("Собрать копию без цензуры", uris => build(uris[0]),
            uris => uris.length === 1 && /^spotify:playlist:/.test(uris[0])).register();

        let active;
        let advanceFrom;
        let lastSelection;
        let pauseConfirmed = false;
        let download;
        let objectURL;
        let transport;
        const style = document.createElement("style");
        style.textContent = `
            .fk-native-hidden { display: none !important }
            .fk-timeline { display:flex; align-items:center; gap:8px; width:100%; min-width:0;
                color:var(--spice-subtext,#aaa); font-size:11px; font-variant-numeric:tabular-nums }
            .fk-timeline input { flex:1; min-width:0; accent-color:var(--spice-button,#1ed760); cursor:pointer }
            .fk-toggle { border:0; border-radius:50%; width:32px; height:32px; padding:0;
                background:var(--spice-text,#fff); color:var(--spice-main,#121212); cursor:pointer }
        `;
        document.head.append(style);

        function createTransport(audio) {
            const row = document.createElement("div");
            row.className = "fk-timeline";
            const toggle = document.createElement("button");
            toggle.className = "fk-toggle";
            const slider = document.createElement("input");
            slider.type = "range";
            slider.min = "0";
            slider.step = "0.1";
            slider.setAttribute("aria-label", "Позиция в оригинальной записи");
            const elapsed = document.createElement("span");
            const total = document.createElement("span");
            audio.hidden = true;
            row.append(elapsed, slider, total, audio);
            let dragging = false;
            let nativeButton, nativeTimeline;
            function time(sec) {
                return Math.floor(sec / 60) + ":" + String(Math.floor(sec % 60)).padStart(2, "0");
            }
            function render() {
                const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
                slider.disabled = !duration;
                slider.max = String(duration);
                if (!dragging) slider.value = String(audio.currentTime);
                elapsed.textContent = time(Number(slider.value));
                total.textContent = time(duration);
                toggle.textContent = audio.paused ? "▶" : "❚❚";
                toggle.setAttribute("aria-label", audio.paused ? "Включить оригинал" : "Приостановить оригинал");
            }
            slider.oninput = () => { dragging = true; elapsed.textContent = time(Number(slider.value)); };
            slider.onchange = () => {
                if (!slider.disabled) audio.currentTime = Number(slider.value);
                dragging = false;
                render();
            };
            slider.onpointercancel = slider.onblur = () => { dragging = false; render(); };
            toggle.onclick = () => {
                if (audio.paused) audio.play().catch(e => notify(e.message, true));
                else audio.pause();
            };
            for (const event of ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "seeked"])
                audio.addEventListener(event, render);
            function mount() {
                const controls = document.querySelector('[data-testid="now-playing-bar"] [data-testid="player-controls"]')
                    ?? document.querySelector('[data-testid="player-controls"]');
                const button = controls?.querySelector('[data-testid="control-button-playpause"]');
                const timeline = controls?.querySelector('[data-testid="playback-position"]')?.parentElement;
                if (!button || !timeline || timeline.contains(button)) return;
                if (button !== nativeButton || !toggle.isConnected) {
                    nativeButton?.classList.remove("fk-native-hidden");
                    nativeButton = button;
                    button.after(toggle);
                    button.classList.add("fk-native-hidden");
                }
                if (timeline !== nativeTimeline || !row.isConnected) {
                    nativeTimeline?.classList.remove("fk-native-hidden");
                    nativeTimeline = timeline;
                    timeline.after(row);
                    timeline.classList.add("fk-native-hidden");
                }
            }
            render();
            mount();
            return {mount, remove() {
                nativeButton?.classList.remove("fk-native-hidden");
                nativeTimeline?.classList.remove("fk-native-hidden");
                toggle.remove();
                row.remove();
            }};
        }
        function stop() {
            if (!active) return;
            const audio = active;
            active = null;
            download?.abort();
            audio.onended = audio.onerror = null;
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
            audio.remove();
            transport?.remove();
            transport = null;
            if (objectURL) URL.revokeObjectURL(objectURL);
            objectURL = null;
        }
        function synchronize() {
            const state = S.Player.data;
            const selection = JSON.stringify([state?.context?.uri, state?.item?.uri, state?.item?.uid]);
            if (lastSelection === selection) {
                transport?.mount();
                if (active && state.isPaused) pauseConfirmed = true;
                else if (active && pauseConfirmed && !state.isPaused) stop();
                return;
            }
            stop();
            const resumeNext = advanceFrom && state?.context?.uri === advanceFrom;
            if (state?.isPaused && !resumeNext) return;
            lastSelection = selection;
            advanceFrom = null;
            const url = load()[state?.context?.uri]?.[state?.item?.uri];
            if (!url) {
                if (resumeNext && state?.item && !S.Player.isPlaying()) S.Player.play();
                return;
            }
            const audio = document.createElement("audio");
            active = audio;
            pauseConfirmed = !!state.isPaused;
            download = new AbortController();
            audio.title = "Оригинальная запись";
            audio.setAttribute("aria-label", audio.title);
            const volume = S.Player.getVolume();
            if (Number.isFinite(volume)) audio.volume = Math.min(1, Math.max(0, volume));
            let stage = "Загрузка файла";
            const failed = error => {
                if (active !== audio) return;
                if (error?.name === "NotAllowedError") {
                    notify("Нажми ▶ на панели оригинальной записи");
                    return;
                }
                const detail = audio.error?.message || error?.message || "ошибка медиаплеера";
                stop();
                notify(stage + ": " + detail, true);
            };
            audio.onerror = failed;
            audio.onended = () => {
                if (active !== audio) return;
                advanceFrom = state.context.uri;
                stop();
                S.Player.next();
            };
            if (!state.isPaused) S.Player.pause();
            transport = createTransport(audio);
            audio.onplaying = () => {
                audio.onplaying = null;
                notify("Играет запись из базы: " + state.item.name);
            };
            const signal = download.signal;
            (async () => {
                const response = await fetch(url, {signal});
                if (!response.ok) throw Error("HTTP " + response.status);
                const bytes = await response.arrayBuffer();
                if (active !== audio) return;
                const header = new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength));
                const signature = String.fromCharCode(...header);
                const type = signature.slice(4, 8) === "ftyp" ? "audio/mp4" :
                    signature.startsWith("OggS") ? "audio/ogg" :
                    signature.startsWith("fLaC") ? "audio/flac" : "audio/mpeg";
                let blob;
                if (type === "audio/mp4") {
                    stage = "Декодирование M4A";
                    blob = await decodeInMemory(bytes, signal);
                } else {
                    blob = new Blob([bytes], {type});
                }
                if (active !== audio) return;
                objectURL = URL.createObjectURL(blob);
                stage = "Воспроизведение " + type;
                audio.src = objectURL;
                await audio.play();
            })().catch(failed);
        }
        S.Player.addEventListener("songchange", synchronize);
        S.Player.addEventListener("onplaypause", synchronize);
        // Spicetify emits songchange for a new URI only. Starting the same
        // song in its playlist copy can change context without that event.
        const timer = setInterval(synchronize, 350);
        window.addEventListener("pagehide", () => clearInterval(timer));
        window.addEventListener("pagehide", stop);
    }
    init();
})();
