import html from './panel.html';
import styles from './panel.css';
import { BACKGROUND_MODE_ECO, getBackgroundMode } from './config.js';

// 独立挂载，避免改变 B 站工具栏的子节点顺序。
const elements = new Map();
export const ui = id => elements.get(id);
let shadow;

// 只读取工具栏坐标。按钮和页面一起滚动，不参与站点的组件渲染。
function alignLauncher(host, button) {
    let toolbar;
    let frame;
    const resize = new ResizeObserver(schedule);
    function schedule() {
        if (!frame && !document.hidden) frame = requestAnimationFrame(position);
    }
    function position() {
        frame = null;
        if (!toolbar?.isConnected) {
            resize.disconnect();
            toolbar = document.querySelector('.video-toolbar-right');
            if (toolbar) {
                resize.observe(toolbar);
                resize.observe(toolbar.parentElement);
            }
        }
        const rect = toolbar?.getBoundingClientRect();
        if (!rect?.width || !rect.height) {
            button.style.visibility = 'hidden';
            return;
        }
        const origin = host.getBoundingClientRect();
        const x = rect.left - origin.left - 16;
        const y = rect.top - origin.top + rect.height / 2;
        button.style.left = x + 'px';
        button.style.top = y + 'px';
        button.style.visibility = 'visible';
    }
    schedule();
    window.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('loadedmetadata', schedule, true);
    window.navigation?.addEventListener('currententrychange', schedule);
    // 处理站内切换及上方内容异步撑开引起的位置变化。
    setInterval(schedule, 1200);
}

export function mountLauncher(onClick) {
    const host = document.createElement('div');
    host.style.cssText = 'all: initial; position: absolute; width: 0; height: 0; inset: 0 auto auto 0; pointer-events: none;';
    shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
        #bsub-dot {
            position: absolute;
            visibility: hidden;
            transform: translate(-100%, -50%);
            z-index: 2;
            display: flex;
            align-items: center;
            gap: 4px;
            padding: 0;
            border: 0;
            background: transparent;
            color: var(--text2, #61666d);
            font: 400 13px/24px system-ui, sans-serif;
            cursor: pointer;
            pointer-events: auto;
            white-space: nowrap;
        }
        #bsub-dot::before { content: '✦'; font-size: 18px; }
        #bsub-dot.no-subtitle {
            opacity: 0.5;
        }
        #bsub-dot.no-subtitle:is(:hover, :focus-visible) { opacity: 1; }
        #bsub-dot:hover, #bsub-dot:focus-visible, #bsub-dot.generating {
            color: #00aeec;
        }
    `;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'bsub-dot';
    button.textContent = 'AI 总结';
    button.title = 'AI 总结 (Alt + Shift + A)';
    button.addEventListener('click', onClick);
    elements.set(button.id, button);
    shadow.append(style, button);
    document.body.append(host);
    alignLauncher(host, button);
}

export function mount() {
    const root = document.createElement('div');
    root.id = 'bsub-panel-root';
    root.innerHTML = html;
    const style = document.createElement('style');
    style.textContent = styles;
    root.prepend(style);
    elements.set(root.id, root);
    for (const node of root.querySelectorAll('[id]')) elements.set(node.id, node);
    shadow.append(root);
    applyBackgroundMode();
    bindPanelGeometry();
}

export function status(text, color = '#86868b') {
    const element = ui('bsub-status-text');
    element.textContent = text;
    element.title = text;
    element.style.color = color;
}

export function showPanel() {
    const panel = ui('bsub-panel');
    panel.classList.add('visible');
    restorePanelPosition(panel);
}

const PANEL_WIDTH_KEY = 'panel_width';
const PANEL_HEIGHT_KEY = 'panel_height';
const PANEL_POSITION_KEY = 'panel_position';

function restorePanelPosition(panel) {
    const position = GM_getValue(PANEL_POSITION_KEY, null);
    if (!position || !Number.isFinite(position.left) || !Number.isFinite(position.top)) return;
    panel.style.left = Math.max(0, Math.min(position.left, window.innerWidth - panel.offsetWidth)) + 'px';
    panel.style.top = Math.max(0, Math.min(position.top, window.innerHeight - panel.offsetHeight)) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
}

function savePanelPosition(panel) {
    const rect = panel.getBoundingClientRect();
    GM_setValue(PANEL_POSITION_KEY, { left: rect.left, top: rect.top });
}

export function applyBackgroundMode() {
    const root = ui('bsub-panel-root');
    if (!root) return;
    root.classList.toggle('bsub-bg-eco', getBackgroundMode() === BACKGROUND_MODE_ECO);
}

function bindPanelGeometry() {
    const panel = ui('bsub-panel');
    const savedWidth = Number(GM_getValue(PANEL_WIDTH_KEY, 380));
    if (Number.isFinite(savedWidth) && savedWidth >= 380 && savedWidth <= 900) {
        panel.style.width = savedWidth + 'px';
    }
    const savedHeight = Number(GM_getValue(PANEL_HEIGHT_KEY, 0));
    if (Number.isFinite(savedHeight) && savedHeight >= 160 && savedHeight <= 1200) {
        panel.style.height = savedHeight + 'px';
        panel.style.maxHeight = 'min(1200px, calc(100vh - 96px))';
        panel.classList.add('bsub-height-adjusted');
    }

    const resizePanel = (edge, rect, delta) => {
        const horizontal = edge === 'left' || edge === 'right';
        const available = horizontal
            ? (edge === 'left' ? rect.right : window.innerWidth - rect.left)
            : (edge === 'top' ? rect.bottom : window.innerHeight - rect.top);
        const maxSize = Math.max(1, Math.min(horizontal ? 900 : 1200,
            horizontal ? window.innerWidth - 48 : window.innerHeight - 16, available));
        const minSize = Math.min(horizontal ? 380 : 160, maxSize);
        const startSize = horizontal ? rect.width : rect.height;
        const direction = edge === 'left' || edge === 'top' ? -1 : 1;
        const size = Math.round(Math.max(minSize, Math.min(maxSize, startSize + direction * delta)));
        if (horizontal) {
            panel.style.width = size + 'px';
            panel.style.left = (edge === 'left' ? rect.right - size : rect.left) + 'px';
            panel.style.right = 'auto';
        } else {
            panel.style.height = size + 'px';
            panel.style.maxHeight = 'min(1200px, calc(100vh - 16px))';
            panel.classList.add('bsub-height-adjusted');
            panel.style.top = (edge === 'top' ? rect.bottom - size : rect.top) + 'px';
            panel.style.bottom = 'auto';
        }
        return size;
    };
    const savePanelSize = (edge, size) => {
        if (edge === 'left' || edge === 'right') {
            if (size >= 380) GM_setValue(PANEL_WIDTH_KEY, size);
        } else if (size >= 160) {
            GM_setValue(PANEL_HEIGHT_KEY, size);
        }
    };
    panel.querySelectorAll('.bsub-resize').forEach(handle => {
        const edge = handle.dataset.edge;
        const horizontal = edge === 'left' || edge === 'right';
        let start = null;
        handle.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            start = {
                coordinate: horizontal ? event.clientX : event.clientY,
                rect: panel.getBoundingClientRect(),
                style: panel.style.cssText,
                heightAdjusted: panel.classList.contains('bsub-height-adjusted'),
            };
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (!start || !handle.hasPointerCapture(event.pointerId)) return;
            resizePanel(edge, start.rect, (horizontal ? event.clientX : event.clientY) - start.coordinate);
        });
        handle.addEventListener('pointerup', event => {
            if (!start || !handle.hasPointerCapture(event.pointerId)) return;
            const size = resizePanel(edge, start.rect, (horizontal ? event.clientX : event.clientY) - start.coordinate);
            savePanelSize(edge, size);
            savePanelPosition(panel);
            start = null;
        });
        handle.addEventListener('pointercancel', () => {
            if (!start) return;
            panel.style.cssText = start.style;
            panel.classList.toggle('bsub-height-adjusted', start.heightAdjusted);
            start = null;
        });
        handle.addEventListener('keydown', event => {
            const backward = horizontal ? 'ArrowLeft' : 'ArrowUp';
            const forward = horizontal ? 'ArrowRight' : 'ArrowDown';
            if (event.key !== backward && event.key !== forward) return;
            event.preventDefault();
            const size = resizePanel(edge, panel.getBoundingClientRect(), event.key === backward ? -20 : 20);
            savePanelSize(edge, size);
            savePanelPosition(panel);
        });
    });

    // 顶部空白区域用于拖动；字幕复制和其他按钮保留原有点击行为。
    const panelBar = ui('bsub-bar');
    let dragStart = null;
    panelBar.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || event.target.closest('#bsub-history-btn, #bsub-line-count, #bsub-bar-actions')) return;
        event.preventDefault();
        const rect = panel.getBoundingClientRect();
        dragStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
        panelBar.setPointerCapture(event.pointerId);
    });
    panelBar.addEventListener('pointermove', event => {
        if (!dragStart || !panelBar.hasPointerCapture(event.pointerId)) return;
        const rect = panel.getBoundingClientRect();
        const left = Math.max(0, Math.min(window.innerWidth - rect.width, dragStart.left + event.clientX - dragStart.x));
        const top = Math.max(0, Math.min(window.innerHeight - rect.height, dragStart.top + event.clientY - dragStart.y));
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        dragStart.moved = true;
    });
    panelBar.addEventListener('pointerup', () => {
        if (dragStart?.moved) savePanelPosition(panel);
        dragStart = null;
    });
    panelBar.addEventListener('pointercancel', () => { dragStart = null; });
    window.addEventListener('resize', () => {
        if (panel.classList.contains('visible')) restorePanelPosition(panel);
    });
}

// 单例 Toast，复用同一个 DOM 元素
let _toastEl = null;
let _toastTimer = null;
export function showToast(message) {
    if (!_toastEl) {
        _toastEl = document.createElement('div');
        _toastEl.style.cssText = `
            position: fixed;
            top: 24px;
            left: 50%;
            transform: translateX(-50%);
            background: rgba(0, 0, 0, 0.7);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            color: white;
            padding: 8px 20px;
            border-radius: 20px;
            font-size: 13px;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
            z-index: 200000;
            opacity: 0;
            transition: opacity 0.25s ease;
            pointer-events: none;
        `;
        shadow.append(_toastEl);
    }
    _toastEl.textContent = message;
    // 节能模式下 toast 也不启用 backdrop-filter，避免漏掉一个 GPU 合成层。
    const toastBlur = getBackgroundMode() === BACKGROUND_MODE_ECO ? 'none' : 'blur(10px)';
    _toastEl.style.backdropFilter = toastBlur;
    _toastEl.style.webkitBackdropFilter = toastBlur;
    // 确保元素可见
    requestAnimationFrame(() => { _toastEl.style.opacity = '1'; });
    // 重置自动隐藏倒计时
    if (_toastTimer) clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => {
        _toastEl.style.opacity = '0';
        _toastTimer = null;
    }, 2000);
}
