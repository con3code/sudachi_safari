const ACTIONS = Object.freeze({
    openPreferences: "open-preferences",
    hostInit: "host-init",
    downloadDictionary: "download-full-dictionary",
    deleteDictionary: "delete-full-dictionary",
    pollProgress: "poll-dictionary-progress",
    setPersistentCache: "set-persistent-cache"
});

const DOWNLOAD_LABELS = Object.freeze({
    ready: "Full辞書をダウンロード",
    inProgress: "ダウンロード中...",
    completed: "ダウンロード済み"
});

const POLL_INTERVAL_MS = 1000;

function show(platform, enabled, useSettingsInsteadOfPreferences) {
    document.body.classList.add(`platform-${platform}`);

    if (useSettingsInsteadOfPreferences) {
        document.getElementsByClassName("platform-mac state-on")[0].innerText = "Sudachi Safari Demo’s extension is currently on. You can turn it off in the Extensions section of Safari Settings.";
        document.getElementsByClassName("platform-mac state-off")[0].innerText = "Sudachi Safari Demo’s extension is currently off. You can turn it on in the Extensions section of Safari Settings.";
        document.getElementsByClassName("platform-mac state-unknown")[0].innerText = "You can turn on Sudachi Safari Demo’s extension in the Extensions section of Safari Settings.";
        document.getElementsByClassName("platform-mac open-preferences")[0].innerText = "Quit and Open Safari Settings…";
    }

    if (typeof enabled === "boolean") {
        document.body.classList.toggle("state-on", enabled);
        document.body.classList.toggle("state-off", !enabled);
    } else {
        document.body.classList.remove("state-on");
        document.body.classList.remove("state-off");
    }
}

function setHostMessage(text) {
    const message = document.getElementById("download-message");
    if (message) {
        message.innerText = text;
    }
}

function post(action, payload = {}) {
    const handler = globalThis.webkit?.messageHandlers?.controller;
    if (!handler || typeof handler.postMessage !== "function") {
        setHostMessage("[警告] ホスト連携の初期化に失敗しました（controller handler unavailable）。");
        return false;
    }
    try {
        handler.postMessage({ action, ...payload });
        return true;
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        setHostMessage(`[警告] ホスト連携送信に失敗しました: ${reason}`);
        return false;
    }
}

function openPreferences() {
    post(ACTIONS.openPreferences);
}

function renderDictionaryMeta(dictionary) {
    const dictionaryMeta = document.getElementById("dictionary-meta");
    if (!dictionaryMeta) {
        return;
    }

    if (dictionary.exists) {
        const sizeMB = (Number(dictionary.size ?? 0) / (1024 * 1024)).toFixed(1);
        dictionaryMeta.innerText = `辞書: ${dictionary.path} (${sizeMB} MB)`;
    } else {
        dictionaryMeta.innerText = "辞書: 未配置";
    }
}

function renderDownloadButtons({ download, dictionary }) {
    const downloadButton = document.getElementById("download-dict");
    const deleteButton = document.getElementById("delete-dict");
    if (!downloadButton || !deleteButton) {
        return;
    }

    if (download.is_downloading) {
        downloadButton.innerText = DOWNLOAD_LABELS.inProgress;
        downloadButton.disabled = true;
        deleteButton.disabled = true;
        return;
    }

    if (dictionary.exists) {
        downloadButton.innerText = DOWNLOAD_LABELS.completed;
        downloadButton.disabled = true;
        deleteButton.disabled = false;
        return;
    }

    downloadButton.innerText = DOWNLOAD_LABELS.ready;
    downloadButton.disabled = false;
    deleteButton.disabled = true;
}

function renderPersistentCacheToggle(enabled) {
    const toggle = document.getElementById("persistent-cache-enabled");
    if (!toggle) {
        return;
    }
    toggle.checked = enabled === true;
}

function setupHostControls() {
    const openButton = document.querySelector("button.open-preferences");
    const downloadButton = document.getElementById("download-dict");
    const deleteButton = document.getElementById("delete-dict");
    const persistentCacheToggle = document.getElementById("persistent-cache-enabled");

    if (openButton) {
        openButton.addEventListener("click", openPreferences);
    }

    if (!downloadButton || !deleteButton) {
        return;
    }

    downloadButton.addEventListener("click", () => {
        post(ACTIONS.downloadDictionary);
    });

    deleteButton.addEventListener("click", () => {
        post(ACTIONS.deleteDictionary);
    });

    if (persistentCacheToggle) {
        persistentCacheToggle.addEventListener("change", (event) => {
            const target = event.target;
            const enabled = target instanceof HTMLInputElement ? target.checked : false;
            post(ACTIONS.setPersistentCache, { enabled });
        });
    }

    if (post(ACTIONS.hostInit)) {
        setInterval(() => {
            post(ACTIONS.pollProgress);
        }, POLL_INTERVAL_MS);
    }
}

window.__sudachiHostUpdate = function (payload) {
    const progress = document.getElementById("download-progress");
    const message = document.getElementById("download-message");
    const dictionaryMeta = document.getElementById("dictionary-meta");

    if (!progress || !message || !dictionaryMeta) {
        return;
    }

    const download = payload?.download ?? {};
    const dictionary = payload?.dictionary ?? {};
    progress.value = Number(download.progress ?? 0);
    message.innerText = download.message ?? "";

    renderDictionaryMeta(dictionary);
    renderDownloadButtons({ download, dictionary });
    renderPersistentCacheToggle(payload?.persistent_cache_enabled === true);
};

setupHostControls();
