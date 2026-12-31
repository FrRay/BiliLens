// 仅在直连失败时监听本次播放器加载。所有出口都移除监听并释放计时器。
function isSubtitleUrl(value) {
    try {
        const url = new URL(value?.url || value, location.href);
        return /^(?:aisubtitle|subtitle)\.hdslb\.com$/i.test(url.hostname);
    } catch {
        return false;
    }
}

function listen(receive) {
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const originalFetch = page.fetch;
    const xhr = page.XMLHttpRequest.prototype;
    const originalOpen = xhr.open;
    const pending = new Map();
    let active = true;
    function wrappedFetch(...args) {
        const promise = originalFetch.apply(this, args);
        if (active && isSubtitleUrl(args[0])) {
            promise.then(response => active && response.ok && response.clone().json())
                .then(json => { if (active && json) receive(json); })
                .catch(() => {});
        }
        return promise;
    }

    function wrappedOpen(method, url, ...rest) {
        const result = originalOpen.call(this, method, url, ...rest);
        if (pending.has(this)) {
            this.removeEventListener('load', pending.get(this));
            pending.delete(this);
        }
        if (active && isSubtitleUrl(url)) {
            const onLoad = () => {
                pending.delete(this);
                if (!active || this.status !== 200) return;
                try {
                    receive(this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
                } catch { /* 非字幕 JSON，继续等待 */ }
            };
            pending.set(this, onLoad);
            this.addEventListener('load', onLoad, { once: true });
        }
        return result;
    }

    function dispose() {
        active = false;
        if (page.fetch === wrappedFetch) page.fetch = originalFetch;
        if (xhr.open === wrappedOpen) xhr.open = originalOpen;
        for (const [request, handler] of pending) request.removeEventListener('load', handler);
        pending.clear();
    }
    try {
        page.fetch = wrappedFetch;
        xhr.open = wrappedOpen;
        return dispose;
    } catch (error) {
        dispose();
        throw error;
    }
}

function finishSubtitleHover(subtitleBtn) {
    subtitleBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    subtitleBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }));
    const player = subtitleBtn.closest('.bpx-player-container');
    if (player && !player.matches(':hover')) {
        player.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }));
    }
}

export function fromPlayer(select, normalize, signal) {
    return new Promise((resolve, reject) => {
        const button = document.querySelector('.bpx-player-ctrl-subtitle');
        if (!button) return reject(new Error('未找到播放器字幕菜单'));
        const pageUrl = location.href;
        let poll;
        let selected;
        let previous;
        const dispose = listen(json => {
            const subtitle = normalize(json);
            if (subtitle) finish(null, subtitle);
        });
        const cancel = () => finish(new DOMException('已取消', 'AbortError'));
        const timeout = setTimeout(() => finish(new Error('未取得可用字幕')), 15000);
        signal.addEventListener('abort', cancel, { once: true });

        function finish(error, subtitle) {
            clearInterval(poll);
            clearTimeout(timeout);
            signal.removeEventListener('abort', cancel);
            dispose();
            if (error) reject(error);
            else resolve(subtitle);
            if (!button.isConnected || location.href !== pageUrl) return;
            finishSubtitleHover(button);
            if (!selected || selected === previous) return;
            // 等播放器应用本次选择后，再还原原来的字幕。不要操作后续视频。
            setTimeout(() => {
                if (!button.isConnected || location.href !== pageUrl || !selected.isConnected) return;
                const current = document.querySelector('.bpx-player-ctrl-subtitle-language-item:is(.active, [aria-selected="true"])');
                if (current && current !== selected) return;
                if (previous?.isConnected) previous.click();
                else document.querySelector('.bpx-player-ctrl-subtitle-close-switch[data-action="close"]')?.click();
            }, 250);
        }

        function selectLanguage() {
            const items = document.querySelectorAll('.bpx-player-ctrl-subtitle-language-item[data-lan]');
            const track = select(Array.from(items, node => ({ node, lan: node.dataset.lan })));
            if (!track) return false;
            previous = Array.from(items).find(item => item.matches('.active, [aria-selected="true"]'));
            selected = track.node;
            selected.click();
            return true;
        }

        try {
            button.dispatchEvent(new MouseEvent('mouseenter'));
            button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            if (!selectLanguage()) {
                button.click();
                poll = setInterval(() => {
                    if (selectLanguage()) clearInterval(poll);
                }, 200);
            }
        } catch (error) {
            finish(error);
        }
    });
}
