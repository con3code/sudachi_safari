export function getRuntimeAPI() {
  if (globalThis.browser?.runtime) {
    return globalThis.browser.runtime;
  }
  if (globalThis.chrome?.runtime) {
    return globalThis.chrome.runtime;
  }
  return null;
}

export function getRuntimeCandidates() {
  const candidates = [];
  const browserRuntime = globalThis.browser?.runtime;
  const chromeRuntime = globalThis.chrome?.runtime;
  if (browserRuntime) {
    candidates.push(browserRuntime);
  }
  if (chromeRuntime && chromeRuntime !== browserRuntime) {
    candidates.push(chromeRuntime);
  }
  return candidates;
}

export function isChromeRuntime(runtime) {
  return runtime && runtime === globalThis.chrome?.runtime;
}

export function callRuntimeSendMessage(runtime, payload) {
  if (typeof runtime?.sendMessage !== "function") {
    return Promise.reject(new Error("runtime.sendMessage is unavailable."));
  }

  if (isChromeRuntime(runtime)) {
    return new Promise((resolve, reject) => {
      runtime.sendMessage(payload, (response) => {
        const lastError = globalThis.chrome?.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)));
          return;
        }
        resolve(response);
      });
    });
  }

  return runtime.sendMessage(payload);
}

export function callRuntimeSendNativeMessage(runtime, hostId, payload) {
  if (typeof runtime?.sendNativeMessage !== "function") {
    return Promise.reject(new Error("runtime.sendNativeMessage is unavailable."));
  }

  if (isChromeRuntime(runtime)) {
    return new Promise((resolve, reject) => {
      runtime.sendNativeMessage(hostId, payload, (response) => {
        const lastError = globalThis.chrome?.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)));
          return;
        }
        resolve(response);
      });
    });
  }

  return runtime.sendNativeMessage(hostId, payload);
}
