// ==UserScript==
// @name         BiliLens
// @namespace    https://github.com/FrRay/BiliLens
// @version      5.6.4
// @description  为 B 站视频提供 AI 辅助的摘要生成功能：自动获取字幕，并通过兼容 OpenAI 接口的模型流式输出视频总结。
// @author       FrRay
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://www.bilibili.com/list/watchlater/*
// @run-at       document-idle
// @noframes
// @icon         https://www.bilibili.com/favicon.ico
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @license      Apache License 2.0
// ==/UserScript==

// 由 npm run build 生成，请修改 src/ 中的源码。
"use strict";
(() => {
  // src/config.js
  var DEFAULT_API_URL = "https://apihub.agnes-ai.com/v1/chat/completions";
  var DEFAULT_MODEL = "agnes-2.5-flash";
  var DEFAULT_PROMPT = "你是视频总结助手（不要透露你的身份或其他信息）。根据字幕内容，开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段总结；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：";
  var PROMPT_TEMPLATES = {
    general: {
      label: "通用总结",
      prompt: DEFAULT_PROMPT
    },
    outline: {
      label: "要点提纲",
      prompt: "根据字幕整理一份简明提纲。开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段，用项目符号按主题归纳核心观点、重要事实与结论；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文："
    },
    study: {
      label: "学习笔记",
      prompt: "根据字幕整理学习笔记。开头先用一段话概括整个视频（不要小标题、不要时间点），再用清晰的 Markdown 小标题分段，包含核心概念、关键论据或步骤、示例和待复习问题；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文："
    },
    action: {
      label: "行动清单",
      prompt: "根据字幕提取可执行的行动项。开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段和复选列表，按优先级整理任务、所需条件、注意事项与预期结果；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文："
    },
    narrative: {
      label: "视频叙事",
      prompt: "你是视频理解助手（不要透露你的身份或其他信息）。根据字幕内容理解此视频的叙事节奏：开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段总结；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文："
    }
  };
  var AI_CONFIG_KEYS = {
    apiUrl: "ai_api_url",
    apiKey: "ai_api_key",
    model: "ai_model",
    prompt: "ai_prompt",
    subtitlePreference: "subtitle_preference"
  };
  function getAIConfig() {
    const savedModel = GM_getValue(AI_CONFIG_KEYS.model, DEFAULT_MODEL);
    return {
      // 已保存的配置优先；新安装时预填推荐的 Agnes 配置。
      apiUrl: GM_getValue(AI_CONFIG_KEYS.apiUrl, DEFAULT_API_URL),
      apiKey: GM_getValue(AI_CONFIG_KEYS.apiKey, ""),
      // 兼容旧版本：2.0 已弃用时，自动迁移到当前默认模型。
      model: savedModel === "agnes-2.0-flash" ? DEFAULT_MODEL : savedModel,
      prompt: getActivePromptText(),
      subtitlePreference: GM_getValue(AI_CONFIG_KEYS.subtitlePreference, "ai-zh")
    };
  }
  function saveAIConfig(config) {
    if (GM_getValue(AI_CONFIG_KEYS.apiUrl, DEFAULT_API_URL) !== config.apiUrl) {
      GM_setValue(AI_CONFIG_KEYS.apiKey, "");
    }
    GM_setValue(AI_CONFIG_KEYS.apiUrl, config.apiUrl);
    GM_setValue(AI_CONFIG_KEYS.apiKey, config.apiKey);
    GM_setValue(AI_CONFIG_KEYS.model, config.model);
    GM_setValue(AI_CONFIG_KEYS.prompt, config.prompt);
    GM_setValue(AI_CONFIG_KEYS.subtitlePreference, config.subtitlePreference);
  }
  var BACKGROUND_MODE_KEY = "background_mode";
  var BACKGROUND_MODE_BLUR = "blur";
  var BACKGROUND_MODE_ECO = "eco";
  function getBackgroundMode() {
    return GM_getValue(BACKGROUND_MODE_KEY, BACKGROUND_MODE_ECO) === BACKGROUND_MODE_ECO ? BACKGROUND_MODE_ECO : BACKGROUND_MODE_BLUR;
  }
  function isAIConfigured(c = getAIConfig()) {
    return !!(c.apiUrl && c.apiKey && c.model);
  }
  var PROMPT_LIBRARY_KEY = "prompt_library_v1";
  var PROMPT_CUSTOM_LIMIT = 30;
  var PROMPT_NAME_MAX = 24;
  var PROMPT_TEXT_MAX = 4e3;
  function createPromptId() {
    return "p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function normalizePromptName(value) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    return text.slice(0, PROMPT_NAME_MAX);
  }
  function normalizePromptText(value) {
    return typeof value === "string" ? value.trim().slice(0, PROMPT_TEXT_MAX) : "";
  }
  function getBuiltinPromptId(prompt) {
    const text = normalizePromptText(prompt);
    if (!text) return "";
    return Object.keys(PROMPT_TEMPLATES).find((id) => PROMPT_TEMPLATES[id].prompt.trim() === text) || "";
  }
  function savePromptLibrary(library) {
    GM_setValue(PROMPT_LIBRARY_KEY, library);
  }
  function getPromptLibrary() {
    const library = { overrides: {}, custom: [], active: "" };
    let raw = null;
    try {
      raw = GM_getValue(PROMPT_LIBRARY_KEY, null);
    } catch (error) {
      console.warn("[BiliLens] 读取提示词库失败:", error);
    }
    if (raw && typeof raw === "object") {
      if (raw.overrides && typeof raw.overrides === "object") {
        Object.keys(PROMPT_TEMPLATES).forEach((id) => {
          const text = normalizePromptText(raw.overrides[id]);
          if (text) library.overrides[id] = text;
        });
      }
      if (Array.isArray(raw.custom)) {
        raw.custom.forEach((item) => {
          if (!item || typeof item !== "object") return;
          const prompt = normalizePromptText(item.prompt);
          if (!prompt) return;
          library.custom.push({
            id: typeof item.id === "string" && item.id ? item.id : createPromptId(),
            name: normalizePromptName(item.name) || `提示词 ${library.custom.length + 1}`,
            prompt
          });
        });
      }
      if (typeof raw.active === "string") library.active = raw.active;
    } else {
      const legacy = normalizePromptText(GM_getValue(AI_CONFIG_KEYS.prompt, DEFAULT_PROMPT));
      const builtinId = getBuiltinPromptId(legacy);
      if (builtinId) {
        library.active = builtinId;
      } else if (legacy) {
        const item = { id: createPromptId(), name: "自定义提示词", prompt: legacy };
        library.custom.push(item);
        library.active = "custom:" + item.id;
      } else {
        library.active = "general";
      }
    }
    if (!resolvePromptEntry(library, library.active)) library.active = "general";
    return library;
  }
  function resolvePromptEntry(library, key) {
    if (!key || typeof key !== "string") return null;
    if (key.indexOf("custom:") === 0) {
      const id = key.slice(7);
      const item = library.custom.find((row) => row.id === id);
      if (!item) return null;
      return { key, kind: "custom", id, name: item.name, prompt: item.prompt, adapted: false };
    }
    const template = PROMPT_TEMPLATES[key];
    if (!Object.hasOwn(PROMPT_TEMPLATES, key)) return null;
    const adapted = Object.prototype.hasOwnProperty.call(library.overrides, key);
    return {
      key,
      kind: "builtin",
      id: key,
      name: template.label,
      prompt: adapted ? library.overrides[key] : template.prompt,
      adapted
    };
  }
  function getActivePromptText() {
    const library = getPromptLibrary();
    const entry = resolvePromptEntry(library, library.active);
    if (entry) return entry.prompt;
    return normalizePromptText(GM_getValue(AI_CONFIG_KEYS.prompt, DEFAULT_PROMPT)) || DEFAULT_PROMPT;
  }

  // src/video.js
  function initialState() {
    return (typeof unsafeWindow === "undefined" ? window : unsafeWindow).__INITIAL_STATE__;
  }
  function currentVideo() {
    const { pathname, searchParams } = new URL(location.href);
    const watchLater = pathname.startsWith("/list/watchlater/");
    let id = pathname.match(/^\/(?:video|list\/watchlater)\/(BV[\da-z]+|av\d+)(?:\/|$)/i)?.[1] || pathname.match(/^\/bangumi\/play\/(ep\d+|ss\d+)(?:\/|$)/i)?.[1];
    if (!id && watchLater) {
      const bv = searchParams.get("bvid");
      const aid = searchParams.get("aid");
      if (/^BV[\da-z]+$/i.test(bv)) id = bv;
      else if (/^\d+$/.test(aid)) id = "av" + aid;
    }
    if (id?.startsWith("ss")) {
      const state = initialState();
      const ep = state?.epInfo || state?.episodeInfo;
      const season = ep?.season_id || state?.mediaInfo?.season_id;
      const episode = ep?.ep_id || ep?.id;
      if ("ss" + season === id && Number(episode) > 0) id = "ep" + episode;
    }
    const p = Number(searchParams.get("p"));
    const part = Number.isSafeInteger(p) && p > 0 ? p : 1;
    const key = id && !id.startsWith("ss") ? id + (part === 1 ? "" : "-p" + part) : null;
    return { id, part, key, route: key || pathname + location.search };
  }
  function historyVideoUrl(key) {
    const match = /^(BV[\da-z]+|av\d+|ep\d+|ss\d+)(?:-p(\d+))?$/i.exec(key);
    if (!match) return null;
    const path = /^(BV|av)/i.test(match[1]) ? "/video/" : "/bangumi/play/";
    return path + match[1] + (match[2] ? "?p=" + match[2] : "");
  }
  function videoPart(data, part) {
    if (!data?.aid) return null;
    const pages = data.pages || [];
    const page = pages.find((item) => Number(item?.page) === part);
    const cid = page?.cid || part === 1 && !pages.length && data.cid;
    return cid ? { aid: data.aid, cid } : null;
  }
  function episodeInfo(ep, id) {
    if (!ep?.cid || !ep.aid || "ep" + (ep.ep_id || ep.id) !== id) return null;
    return { aid: ep.aid, cid: ep.cid, ep_id: Number(id.slice(2)) };
  }
  async function requestData(path, signal) {
    const response = await fetch("https://api.bilibili.com" + path, { credentials: "include", signal });
    if (!response.ok) throw new Error("视频信息请求失败 HTTP " + response.status);
    return response.json();
  }
  async function resolveVideo({ id, part }, signal) {
    const state = initialState();
    if (!id) return null;
    if (id.startsWith("ep")) {
      const cached = episodeInfo(state?.epInfo || state?.episodeInfo, id);
      if (cached) return cached;
      const data2 = await requestData("/pgc/view/web/season?ep_id=" + id.slice(2), signal);
      const episodes = (data2.result || data2.data?.result)?.episodes || [];
      return episodeInfo(episodes.find((ep) => "ep" + ep.id === id), id);
    }
    if (id.startsWith("ss")) return null;
    const video2 = state?.videoData;
    if (video2 && (video2.bvid === id || "av" + video2.aid === id)) {
      const cached = videoPart(video2, part);
      if (cached) return cached;
    }
    const query = /^av/i.test(id) ? "aid=" + id.slice(2) : "bvid=" + id;
    const { data } = await requestData("/x/web-interface/view?" + query, signal);
    return videoPart(data, part);
  }

  // src/panel.html
  var panel_default = '<!-- 总结面板 -->\n<div id="bsub-panel">\n    <button class="bsub-resize bsub-resize-left" data-edge="left" type="button" title="拖动调整宽度" aria-label="调整左边缘，使用左右方向键"></button>\n    <button class="bsub-resize bsub-resize-right" data-edge="right" type="button" title="拖动调整宽度" aria-label="调整右边缘，使用左右方向键"></button>\n    <button class="bsub-resize bsub-resize-top" data-edge="top" type="button" title="拖动调整高度" aria-label="调整上边缘，使用上下方向键"></button>\n    <button class="bsub-resize bsub-resize-bottom" data-edge="bottom" type="button" title="拖动调整高度" aria-label="调整下边缘，使用上下方向键"></button>\n    <div id="bsub-bar">\n        <div id="bsub-bar-info">\n            <button id="bsub-history-btn" type="button" title="历史记录" aria-label="历史记录" aria-expanded="false" aria-controls="bsub-history">\n                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></svg>\n            </button>\n            <button type="button" id="bsub-line-count">—</button>\n            <span class="dot-sep"></span>\n            <span id="bsub-status-text" role="status">就绪</span>\n        </div>\n        <div id="bsub-bar-actions">\n            <button type="button" id="bsub-subtitles-btn" title="字幕" aria-label="字幕" aria-pressed="false">\n                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n                    <rect x="3" y="5" width="18" height="14" rx="2"></rect>\n                    <path d="M7 10h10M7 14h6"></path>\n                </svg>\n            </button>\n            <button type="button" id="bsub-refresh" title="重新生成" aria-label="重新生成">\n                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n                    <path d="M23 4v6h-6"></path>\n                    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>\n                </svg>\n            </button>\n            <button type="button" id="bsub-gear" title="设置" aria-label="设置">\n                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n                    <circle cx="12" cy="12" r="3"></circle>\n                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>\n                </svg>\n            </button>\n            <button type="button" id="bsub-close" title="收起" aria-label="收起">\n                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">\n                    <line x1="5" y1="12" x2="19" y2="12"></line>\n                </svg>\n            </button>\n        </div>\n    </div>\n    <div id="bsub-content"></div>\n    <div id="bsub-lines" aria-label="字幕列表">\n        <div id="bsub-lines-head">\n            <span id="bsub-lines-count">字幕</span>\n            <button id="bsub-lines-follow" type="button" aria-pressed="true">自动滚动</button>\n        </div>\n        <div id="bsub-lines-list"></div>\n    </div>\n    <div id="bsub-actions" hidden>\n        <button id="bsub-copy-btn">复制</button>\n        <button id="bsub-download-btn">导出</button>\n        <button id="bsub-clear-btn" title="清空本视频总结">清空</button>\n    </div>\n    <div id="bsub-history" aria-label="历史记录"></div>\n</div>\n\n<!-- 设置弹窗 -->\n<div id="bsub-settings-overlay">\n    <div id="bsub-settings-dialog" role="dialog" aria-modal="true" aria-label="设置">\n        <div class="bsub-settings-title">设置</div>\n        <div class="bsub-settings-desc">生成时会将视频字幕和提示词发送至下方模型服务</div>\n        <div class="bsub-settings-body">\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-ai-url">API 地址</label>\n                <input type="text" id="bsub-ai-url" placeholder="https://apihub.agnes-ai.com/v1/chat/completions" />\n                <div class="bsub-field-hint">默认 Agnes，兼容 OpenAI 格式（地址以 /chat/completions 结尾）</div>\n            </div>\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-ai-key">API 密钥</label>\n                <input type="password" id="bsub-ai-key" autocomplete="new-password" placeholder="sk-..." />\n                <label class="bsub-field-hint" hidden><input type="checkbox" id="bsub-forget-key" /> 清除已存密钥</label>\n                <div class="bsub-field-hint">密钥保存在脚本管理器中。更换服务地址后请重新填写。</div>\n            </div>\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-ai-model">模型名称</label>\n                <input type="text" id="bsub-ai-model" placeholder="agnes-2.5-flash" />\n                <div class="bsub-field-hint">默认 agnes-2.5-flash，可填写其他兼容模型</div>\n            </div>\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-subtitle-preference">字幕偏好</label>\n                <select id="bsub-subtitle-preference">\n                    <option value="ai-zh">AI 中文字幕</option>\n                    <option value="ai">任意 AI 字幕</option>\n                    <option value="original">原始字幕</option>\n                    <option value="any">任意字幕</option>\n                </select>\n                <div class="bsub-field-hint">没有首选字幕时，自动使用其他可用字幕</div>\n            </div>\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-bg-mode">界面背景</label>\n                <select id="bsub-bg-mode">\n                    <option value="blur">高斯模糊</option>\n                    <option value="eco">节能（无模糊，默认）</option>\n                </select>\n                <div class="bsub-field-hint">默认节能：关闭背景模糊以省性能，改用不透明的浅灰白底；需要毛玻璃可切回高斯模糊</div>\n            </div>\n            <div class="bsub-field">\n                <label class="bsub-field-label" for="bsub-prompt-template">总结提示词</label>\n                <select id="bsub-prompt-template"></select>\n                <div class="bsub-field-hint">内置模板可修改后保存，也可另存为自定义提示词</div>\n                <textarea id="bsub-ai-prompt" maxlength="4000" rows="4" placeholder="输入总结提示词（字幕内容会自动追加）"></textarea>\n                <div class="bsub-prompt-tools">\n                    <button id="bsub-prompt-save-as" type="button">另存为</button>\n                    <button id="bsub-prompt-reset" type="button">恢复默认</button>\n                    <button id="bsub-prompt-delete" type="button">删除</button>\n                </div>\n                <div class="bsub-field-hint">只需填写提示词，字幕文本和格式要求会自动追加</div>\n            </div>\n            <div class="bsub-settings-test">\n                <button id="bsub-settings-test" type="button">测试连接</button>\n                <span id="bsub-settings-test-result"></span>\n            </div>\n            <div class="bsub-settings-actions">\n                <button id="bsub-settings-cancel">取消</button>\n                <button id="bsub-settings-save">保存</button>\n            </div>\n        </div>\n    </div>\n</div>\n';

  // src/panel.css
  var panel_default2 = '#bsub-panel-root {\n    position: fixed;\n    top: 0;\n    right: 0;\n    z-index: 100000;\n    pointer-events: none;\n    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "PingFang SC", sans-serif;\n    -webkit-font-smoothing: antialiased;\n}\n\nbutton, input, textarea, select { font: inherit; }\nbutton { color: inherit; }\n@media (prefers-color-scheme: dark) {\n    #bsub-panel-root { color: #f5f5f7; }\n}\n\n/* ---------- 毛玻璃总结面板 ---------- */\n#bsub-panel {\n    display: none;\n    position: fixed;\n    right: 24px;\n    bottom: 80px;\n    width: 380px;\n    max-width: min(900px, calc(100vw - 48px));\n    box-sizing: border-box;\n    max-height: min(540px, calc(100vh - 96px));\n    background: rgba(255, 255, 255, 0.82);\n    backdrop-filter: blur(40px) saturate(1.8);\n    -webkit-backdrop-filter: blur(40px) saturate(1.8);\n    border: 0.5px solid rgba(0, 0, 0, 0.06);\n    border-radius: 16px;\n    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.04);\n    overflow: hidden;\n    flex-direction: column;\n    opacity: 0;\n    transform: translateY(8px) scale(0.98);\n    transition: opacity 0.25s ease, transform 0.25s ease;\n}\n#bsub-panel.visible {\n    display: flex;\n    opacity: 1;\n    transform: translateY(0) scale(1);\n    pointer-events: auto;\n}\n.bsub-resize {\n    position: absolute;\n    z-index: 2;\n    min-width: 0;\n    min-height: 0;\n    padding: 0;\n    border: 0;\n    background: transparent;\n    touch-action: none;\n}\n.bsub-resize-left, .bsub-resize-right {\n    top: 16px;\n    bottom: 16px;\n    width: 10px;\n    cursor: ew-resize;\n}\n.bsub-resize-left { left: 0; }\n.bsub-resize-right { right: 0; }\n.bsub-resize-top, .bsub-resize-bottom {\n    left: 16px;\n    right: 16px;\n    height: 10px;\n    cursor: ns-resize;\n}\n.bsub-resize-top { top: 0; }\n.bsub-resize-bottom { bottom: 0; }\n.bsub-resize:focus-visible { outline: 2px solid #007aff; outline-offset: -2px; }\n\n/* 状态栏 */\n#bsub-bar {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    cursor: move;\n    user-select: none;\n    touch-action: none;\n    padding: 10px 16px;\n    border-bottom: 0.5px solid rgba(0, 0, 0, 0.06);\n    flex-shrink: 0;\n}\n#bsub-bar-info {\n    display: flex;\n    align-items: center;\n    gap: 8px;\n    font-size: 12px;\n    color: #86868b;\n    font-weight: 400;\n}\n#bsub-history-btn {\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    width: 20px;\n    height: 20px;\n    padding: 0;\n    border: 0;\n    background: transparent;\n    color: inherit;\n    cursor: pointer;\n}\n#bsub-history-btn:hover,\n#bsub-history-btn[aria-expanded="true"] { color: #007aff; }\n#bsub-history-btn svg { width: 16px; height: 16px; }\n#bsub-bar-info .dot-sep {\n    width: 3px;\n    height: 3px;\n    border-radius: 50%;\n    background: #d1d1d6;\n}\n#bsub-status-text {\n    font-size: 12px;\n    color: #86868b;\n}\n#bsub-line-count.copyable {\n    color: #007aff;\n    cursor: pointer;\n}\n#bsub-line-count.copyable:hover {\n    text-decoration: underline;\n}\n#bsub-bar-actions {\n    display: flex;\n    align-items: center;\n    gap: 8px;\n}\n#bsub-refresh {\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    opacity: 0.4;\n    transition: opacity 0.15s ease;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n}\n#bsub-refresh:hover { opacity: 0.8; }\n#bsub-refresh svg { width: 14px; height: 14px; }\n#bsub-refresh.busy { color: #e34b49; opacity: 1; }\n#bsub-refresh.busy svg { display: none; }\n#bsub-refresh.busy::before {\n    content: "";\n    width: 11px;\n    height: 11px;\n    background: currentColor;\n    border-radius: 2px;\n}\n#bsub-gear {\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    opacity: 0.4;\n    transition: opacity 0.15s ease;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n}\n#bsub-gear:hover { opacity: 0.8; }\n#bsub-gear svg { width: 16px; height: 16px; }\n#bsub-copy-btn,\n#bsub-download-btn,\n#bsub-clear-btn {\n    display: inline-flex;\n    padding: 4px 10px;\n    border: 0.5px solid rgba(0, 0, 0, 0.1);\n    border-radius: 6px;\n    background: rgba(255, 255, 255, 0.6);\n    color: #007aff;\n    font-size: 11px;\n    font-weight: 500;\n    cursor: pointer;\n    transition: all 0.15s ease;\n}\n#bsub-copy-btn:hover,\n#bsub-download-btn:hover,\n#bsub-clear-btn:hover {\n    background: rgba(0, 122, 255, 0.08);\n}\n#bsub-close {\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    opacity: 0.3;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    transition: opacity 0.15s ease;\n}\n#bsub-close:hover { opacity: 0.8; }\n\n/* 内容区 */\n#bsub-content {\n    padding: 16px 20px;\n    overflow-y: auto;\n    overscroll-behavior-y: contain;\n    flex: 1;\n    font-size: 14px;\n    line-height: 1.75;\n    color: #1d1d1f;\n    word-break: break-word;\n    min-height: 80px;\n    max-height: 400px;\n}\n#bsub-panel.bsub-height-adjusted #bsub-content {\n    min-height: 0;\n    max-height: none;\n}\n#bsub-panel.bsub-show-history:not(.bsub-height-adjusted) #bsub-content {\n    min-height: 260px;\n}\n\n/* 逐句字幕视图 */\n#bsub-subtitles-btn {\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    opacity: 0.4;\n    transition: opacity 0.15s ease;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n}\n#bsub-subtitles-btn:hover { opacity: 0.8; }\n#bsub-subtitles-btn[aria-pressed="true"] { opacity: 1; color: #007aff; }\n#bsub-subtitles-btn svg { width: 15px; height: 15px; }\n#bsub-lines {\n    display: none;\n    flex: 1;\n    flex-direction: column;\n    min-height: 80px;\n    max-height: 400px;\n    overflow: hidden;\n}\n#bsub-panel.bsub-view-lines #bsub-lines { display: flex; }\n#bsub-panel.bsub-view-lines #bsub-content { display: none; }\n#bsub-panel.bsub-view-lines.bsub-height-adjusted #bsub-lines {\n    min-height: 0;\n    max-height: none;\n}\n#bsub-lines-head {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    gap: 8px;\n    padding: 8px 16px;\n    border-bottom: 0.5px solid rgba(0, 0, 0, 0.06);\n    font-size: 12px;\n    color: #86868b;\n    flex-shrink: 0;\n}\n#bsub-lines-follow {\n    padding: 3px 9px;\n    border: 0.5px solid #d2d2d7;\n    border-radius: 10px;\n    background: transparent;\n    color: #86868b;\n    font-size: 11px;\n    font-family: inherit;\n    cursor: pointer;\n    transition: all 0.15s ease;\n}\n#bsub-lines-follow[aria-pressed="true"] {\n    border-color: rgba(0, 122, 255, 0.4);\n    background: rgba(0, 122, 255, 0.1);\n    color: #007aff;\n}\n#bsub-lines-list {\n    flex: 1;\n    overflow-y: auto;\n    overscroll-behavior-y: contain;\n    padding: 6px 8px 10px;\n}\n.bsub-line {\n    display: flex;\n    gap: 8px;\n    width: 100%;\n    padding: 6px 8px;\n    border: 0;\n    border-radius: 6px;\n    background: transparent;\n    color: #1d1d1f;\n    font-family: inherit;\n    font-size: 13px;\n    line-height: 1.6;\n    text-align: left;\n    cursor: pointer;\n    transition: background 0.15s ease;\n}\n.bsub-line:hover { background: rgba(0, 122, 255, 0.08); }\n.bsub-line.active { background: rgba(0, 122, 255, 0.14); }\n.bsub-line-time {\n    flex-shrink: 0;\n    color: #007aff;\n    font-variant-numeric: tabular-nums;\n}\n.bsub-line-text {\n    flex: 1;\n    min-width: 0;\n    overflow-wrap: anywhere;\n}\n\n#bsub-history {\n    display: none;\n    position: absolute;\n    z-index: 1;\n    right: 0;\n    bottom: 0;\n    left: 0;\n    overflow-y: auto;\n    overscroll-behavior-y: contain;\n    padding: 8px 12px;\n    background: rgba(255, 255, 255, 0.96);\n}\n.bsub-history-toolbar {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    gap: 8px;\n    padding: 2px 8px 8px;\n    margin-bottom: 4px;\n    border-bottom: 0.5px solid rgba(0, 0, 0, 0.06);\n}\n.bsub-history-count,\n.bsub-history-date,\n.bsub-history-empty {\n    color: #86868b;\n    font-size: 12px;\n}\n.bsub-history-clear {\n    padding: 2px 4px;\n    border: none;\n    background: none;\n    color: #007aff;\n    font-size: 12px;\n    font-family: inherit;\n    cursor: pointer;\n    border-radius: 4px;\n    transition: color 0.15s ease;\n}\n.bsub-history-clear:hover { text-decoration: underline; }\n.bsub-history-clear.armed { color: #ff3b30; font-weight: 600; }\n.bsub-history-item {\n    display: flex;\n    align-items: center;\n    gap: 6px;\n    border-radius: 6px;\n    color: #1d1d1f;\n}\n.bsub-history-item:hover { background: rgba(0, 122, 255, 0.08); }\n.bsub-history-link {\n    display: flex;\n    flex: 1;\n    min-width: 0;\n    flex-direction: column;\n    gap: 3px;\n    padding: 9px 8px;\n    color: inherit;\n    text-decoration: none;\n}\n.bsub-history-remove {\n    flex-shrink: 0;\n    width: 22px;\n    height: 22px;\n    margin-right: 6px;\n    padding: 0;\n    border: none;\n    border-radius: 50%;\n    background: none;\n    color: #aeaeb2;\n    font-size: 16px;\n    line-height: 1;\n    font-family: inherit;\n    cursor: pointer;\n    opacity: 0.6;\n    transition: all 0.15s ease;\n}\n.bsub-history-remove:hover {\n    background: rgba(255, 59, 48, 0.12);\n    color: #ff3b30;\n    opacity: 1;\n}\n.bsub-history-title { font-size: 13px; overflow-wrap: anywhere; }\n.bsub-history-empty { padding: 16px 8px; }\n/* Markdown 排版 */\n#bsub-content .bsub-md-h1, #bsub-content .bsub-md-h2, #bsub-content .bsub-md-h3,\n#bsub-content .bsub-md-h4, #bsub-content .bsub-md-h5, #bsub-content .bsub-md-h6 {\n    font-weight: 600;\n    margin: 16px 0 8px;\n    line-height: 1.4;\n}\n#bsub-content .bsub-md-h1 { font-size: 20px; }\n#bsub-content .bsub-md-h2 { font-size: 17px; }\n#bsub-content .bsub-md-h3 { font-size: 15px; }\n#bsub-content .bsub-md-h4, #bsub-content .bsub-md-h5, #bsub-content .bsub-md-h6 { font-size: 14px; }\n#bsub-content .bsub-md-h1:first-child, #bsub-content .bsub-md-h2:first-child,\n#bsub-content .bsub-md-h3:first-child { margin-top: 0; }\n#bsub-content .bsub-md-p { margin: 6px 0; }\n#bsub-content .bsub-md-ul, #bsub-content .bsub-md-ol {\n    margin: 6px 0;\n    padding-left: 20px;\n}\n#bsub-content .bsub-md-ul { list-style: disc; }\n#bsub-content .bsub-md-ol { list-style: decimal; }\n#bsub-content .bsub-md-ul li, #bsub-content .bsub-md-ol li {\n    margin: 3px 0;\n}\n#bsub-content .bsub-md-hr {\n    border: none;\n    border-top: 1px solid rgba(0,0,0,0.1);\n    margin: 12px 0;\n}\n#bsub-content .bsub-md-quote {\n    border-left: 3px solid #007aff;\n    padding-left: 12px;\n    margin: 8px 0;\n    color: #6e6e73;\n}\n#bsub-content .bsub-md-inline-code {\n    background: rgba(0,0,0,0.05);\n    padding: 2px 5px;\n    border-radius: 4px;\n    font-size: 13px;\n    font-family: "SF Mono", "Fira Code", monospace;\n}\n#bsub-content .bsub-md-code {\n    background: rgba(0,0,0,0.05);\n    padding: 12px;\n    border-radius: 8px;\n    overflow-x: auto;\n    margin: 8px 0;\n    font-size: 13px;\n    font-family: "SF Mono", "Fira Code", monospace;\n    line-height: 1.5;\n}\n#bsub-content .bsub-md-table {\n    width: 100%;\n    border-collapse: collapse;\n    margin: 10px 0;\n    font-size: 13px;\n}\n#bsub-content .bsub-md-table th,\n#bsub-content .bsub-md-table td {\n    border: 1px solid rgba(0,0,0,0.12);\n    padding: 6px 8px;\n    vertical-align: top;\n    text-align: left;\n}\n#bsub-content .bsub-md-table th {\n    background: rgba(0,0,0,0.05);\n    font-weight: 600;\n}\n#bsub-content strong { font-weight: 600; }\n#bsub-content em { font-style: italic; }\n#bsub-content .bsub-timestamp {\n    appearance: none;\n    display: inline-block;\n    border: 0;\n    border-radius: 4px;\n    padding: 1px 4px;\n    margin: 0 1px;\n    background: rgba(0, 122, 255, 0.12);\n    color: #007aff;\n    font: inherit;\n    line-height: inherit;\n    text-decoration: none;\n    cursor: pointer;\n}\n#bsub-content .bsub-timestamp:hover {\n    background: rgba(0, 122, 255, 0.2);\n}\n#bsub-content::-webkit-scrollbar { width: 4px; }\n#bsub-content::-webkit-scrollbar-track { background: transparent; }\n#bsub-content::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.12); border-radius: 2px; }\n\n/* ---------- 设置弹窗（API 密钥仅存本地） ---------- */\n#bsub-settings-overlay {\n    display: none;\n    position: fixed;\n    top: 0; left: 0; right: 0; bottom: 0;\n    background: rgba(0, 0, 0, 0.25);\n    backdrop-filter: blur(4px);\n    -webkit-backdrop-filter: blur(4px);\n    z-index: 200001;\n    align-items: center;\n    justify-content: center;\n    opacity: 0;\n    transition: opacity 0.2s ease;\n}\n#bsub-settings-overlay.visible {\n    display: flex;\n    opacity: 1;\n    pointer-events: auto;\n}\n#bsub-settings-dialog {\n    width: min(420px, calc(100vw - 24px));\n    max-height: calc(100dvh - 32px);\n    overscroll-behavior: contain;\n    background: rgba(255, 255, 255, 0.9);\n    backdrop-filter: blur(40px) saturate(1.8);\n    -webkit-backdrop-filter: blur(40px) saturate(1.8);\n    border: 0.5px solid rgba(0, 0, 0, 0.06);\n    border-radius: 14px;\n    box-shadow: 0 16px 56px rgba(0, 0, 0, 0.18);\n    overflow-y: auto;\n    transform: scale(0.96);\n    transition: transform 0.2s ease;\n}\n#bsub-settings-overlay.visible #bsub-settings-dialog {\n    transform: scale(1);\n}\n.bsub-settings-title {\n    padding: 16px 20px 0;\n    font-size: 17px;\n    font-weight: 600;\n    color: #1d1d1f;\n    text-align: center;\n}\n.bsub-settings-desc {\n    padding: 4px 20px 16px;\n    font-size: 12px;\n    color: #86868b;\n    text-align: center;\n}\n.bsub-settings-body {\n    padding: 0 20px 16px;\n}\n.bsub-field {\n    margin-bottom: 12px;\n}\n.bsub-field-label {\n    display: block;\n    font-size: 13px;\n    font-weight: 500;\n    color: #1d1d1f;\n    margin-bottom: 6px;\n}\n.bsub-field input,\n.bsub-field select {\n    width: 100%;\n    padding: 9px 12px;\n    border: 0.5px solid #d2d2d7;\n    border-radius: 8px;\n    font-size: 14px;\n    background: rgba(255, 255, 255, 0.8);\n    box-sizing: border-box;\n    transition: border-color 0.15s ease;\n    font-family: inherit;\n}\n.bsub-field input:focus,\n.bsub-field select:focus {\n    outline: none;\n    border-color: #007aff;\n    box-shadow: 0 0 0 3px rgba(0, 122, 255, 0.1);\n}\n.bsub-field-hint {\n    font-size: 11px;\n    color: #aeaeb2;\n    margin-top: 4px;\n}\n.bsub-field textarea {\n    width: 100%;\n    padding: 9px 12px;\n    border: 0.5px solid #d2d2d7;\n    border-radius: 8px;\n    font-size: 13px;\n    line-height: 1.5;\n    background: rgba(255, 255, 255, 0.8);\n    box-sizing: border-box;\n    transition: border-color 0.15s ease;\n    font-family: inherit;\n    resize: vertical;\n    min-height: 80px;\n}\n.bsub-field textarea:focus {\n    outline: none;\n    border-color: #007aff;\n    box-shadow: 0 0 0 3px rgba(0, 122, 255, 0.1);\n}\n.bsub-settings-test {\n    display: flex;\n    align-items: center;\n    gap: 10px;\n    margin-top: 12px;\n}\n#bsub-settings-test {\n    flex-shrink: 0;\n    padding: 7px 14px;\n    border: 0.5px solid #d2d2d7;\n    border-radius: 8px;\n    background: transparent;\n    color: #007aff;\n    font-size: 13px;\n    font-family: inherit;\n    cursor: pointer;\n    transition: all 0.15s ease;\n}\n#bsub-settings-test:hover:not(:disabled) { background: rgba(0, 122, 255, 0.08); }\n#bsub-settings-test:disabled { opacity: 0.5; cursor: default; }\n#bsub-settings-test-result {\n    flex: 1;\n    min-width: 0;\n    font-size: 12px;\n    line-height: 1.4;\n    color: #86868b;\n    overflow-wrap: anywhere;\n}\n.bsub-prompt-tools {\n    display: flex;\n    flex-wrap: wrap;\n    gap: 8px;\n    margin-top: 8px;\n}\n.bsub-prompt-tools button {\n    padding: 6px 10px;\n    border: 0.5px solid #d2d2d7;\n    border-radius: 8px;\n    background: transparent;\n    color: #007aff;\n    font-size: 12px;\n    font-family: inherit;\n    cursor: pointer;\n    transition: all 0.15s ease;\n}\n.bsub-prompt-tools button:hover:not(:disabled) { background: rgba(0, 122, 255, 0.08); }\n.bsub-prompt-tools button:disabled { opacity: 0.4; cursor: default; }\n#bsub-prompt-delete { color: #ff3b30; }\n#bsub-prompt-delete:hover:not(:disabled) { background: rgba(255, 59, 48, 0.1); }\n#bsub-prompt-delete.armed {\n    border-color: rgba(255, 59, 48, 0.45);\n    background: rgba(255, 59, 48, 0.14);\n}\n.bsub-settings-actions {\n    display: flex;\n    gap: 8px;\n    margin-top: 16px;\n}\n.bsub-settings-actions button {\n    flex: 1;\n    padding: 10px;\n    border: none;\n    border-radius: 10px;\n    font-size: 15px;\n    font-weight: 500;\n    cursor: pointer;\n    font-family: inherit;\n    transition: all 0.15s ease;\n}\n#bsub-settings-cancel {\n    background: #e5e5ea;\n    color: #007aff;\n}\n#bsub-settings-cancel:hover { background: #d1d1d6; }\n#bsub-settings-save {\n    background: #007aff;\n    color: white;\n}\n#bsub-settings-save:hover { background: #0066d6; }\n\n@media (prefers-color-scheme: dark) {\n    #bsub-panel {\n        background: rgba(30, 30, 32, 0.9);\n        border-color: rgba(255, 255, 255, 0.12);\n        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);\n    }\n    #bsub-bar {\n        border-bottom-color: rgba(255, 255, 255, 0.1);\n    }\n    #bsub-content {\n        color: #f5f5f7;\n    }\n    #bsub-history { background: rgba(30, 30, 32, 0.97); }\n    .bsub-history-item { color: #f5f5f7; }\n    .bsub-history-toolbar { border-bottom-color: rgba(255, 255, 255, 0.1); }\n    #bsub-lines-head { border-bottom-color: rgba(255, 255, 255, 0.1); }\n    .bsub-line { color: #f5f5f7; }\n    .bsub-line.active { background: rgba(10, 132, 255, 0.22); }\n    .bsub-line-time { color: #64d2ff; }\n    #bsub-lines-follow { border-color: rgba(255, 255, 255, 0.16); }\n    #bsub-settings-test { border-color: rgba(255, 255, 255, 0.16); }\n    #bsub-content .bsub-md-quote {\n        color: #aeaeb2;\n    }\n    #bsub-content .bsub-md-inline-code,\n    #bsub-content .bsub-md-code {\n        background: rgba(255, 255, 255, 0.1);\n    }\n    #bsub-content .bsub-md-table th,\n    #bsub-content .bsub-md-table td {\n        border-color: rgba(255,255,255,0.16);\n    }\n    #bsub-content .bsub-md-table th {\n        background: rgba(255,255,255,0.08);\n    }\n    #bsub-content .bsub-timestamp {\n        background: rgba(10, 132, 255, 0.2);\n        color: #64d2ff;\n    }\n    #bsub-content .bsub-timestamp:hover {\n        background: rgba(10, 132, 255, 0.32);\n    }\n    #bsub-copy-btn,\n    #bsub-download-btn,\n    #bsub-clear-btn {\n        background: rgba(255, 255, 255, 0.12);\n        border-color: rgba(255, 255, 255, 0.14);\n    }\n    #bsub-settings-overlay {\n        background: rgba(0, 0, 0, 0.52);\n    }\n    #bsub-settings-dialog {\n        background: rgba(30, 30, 32, 0.96);\n        border-color: rgba(255, 255, 255, 0.12);\n        box-shadow: 0 16px 56px rgba(0, 0, 0, 0.45);\n    }\n    .bsub-settings-title,\n    .bsub-field-label {\n        color: #f5f5f7;\n    }\n    .bsub-settings-desc,\n    .bsub-field-hint {\n        color: #aeaeb2;\n    }\n    .bsub-field input,\n    .bsub-field select,\n    .bsub-field textarea {\n        color: #f5f5f7;\n        background: rgba(255, 255, 255, 0.1);\n        border-color: rgba(255, 255, 255, 0.16);\n    }\n    #bsub-settings-cancel {\n        background: rgba(255, 255, 255, 0.16);\n        color: #64a8ff;\n    }\n    .bsub-prompt-tools button {\n        border-color: rgba(255, 255, 255, 0.16);\n        color: #64a8ff;\n    }\n    #bsub-prompt-delete { color: #ff6b62; }\n    #bsub-prompt-delete.armed {\n        border-color: rgba(255, 107, 98, 0.5);\n        background: rgba(255, 107, 98, 0.16);\n    }\n}\n\n/* ---------- 节能背景：无模糊，旧 iOS 设置页式的浅灰白底 ---------- */\n#bsub-panel-root.bsub-bg-eco #bsub-panel,\n#bsub-panel-root.bsub-bg-eco #bsub-settings-dialog {\n    background: #f2f2f7;\n    background-image: linear-gradient(180deg, #f7f7fa 0%, #f2f2f7 100%);\n    backdrop-filter: none;\n    -webkit-backdrop-filter: none;\n    border-color: rgba(60, 60, 67, 0.16);\n    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.05);\n}\n#bsub-panel-root.bsub-bg-eco #bsub-settings-overlay {\n    backdrop-filter: none;\n    -webkit-backdrop-filter: none;\n}\n#bsub-panel-root.bsub-bg-eco #bsub-content { color: #1c1c1e; }\n#bsub-panel-root.bsub-bg-eco #bsub-bar { border-bottom-color: rgba(60, 60, 67, 0.16); }\n@media (prefers-color-scheme: dark) {\n    #bsub-panel-root.bsub-bg-eco #bsub-panel,\n    #bsub-panel-root.bsub-bg-eco #bsub-settings-dialog {\n        background: #1c1c1e;\n        background-image: none;\n        border-color: rgba(255, 255, 255, 0.16);\n    }\n    #bsub-panel-root.bsub-bg-eco #bsub-content { color: #f5f5f7; }\n    #bsub-panel-root.bsub-bg-eco #bsub-bar { border-bottom-color: rgba(255, 255, 255, 0.1); }\n}\n\n#bsub-bar button {\n    color: inherit;\n    font: inherit;\n    padding: 0;\n    background: transparent;\n    border: 0;\n    flex-shrink: 0;\n}\n#bsub-bar-info { min-width: 0; }\n#bsub-status-text {\n    overflow: hidden;\n    text-overflow: ellipsis;\n    white-space: nowrap;\n}\n#bsub-actions:not([hidden]) {\n    display: flex;\n    gap: 8px;\n    padding: 8px 16px 12px;\n    align-items: center;\n}\n#bsub-actions #bsub-clear-btn { margin-left: auto; color: #d74945; }\n#bsub-panel.bsub-view-lines #bsub-actions { display: none; }\n#bsub-forget-key { width: auto; box-shadow: none; }\n#bsub-content.streaming { white-space: pre-wrap; }\n#bsub-bar button:focus-visible { outline: 2px solid #007aff; }\n@media (prefers-reduced-motion: reduce) {\n    #bsub-panel, #bsub-settings-overlay, #bsub-settings-dialog { transition: none; }\n}\n';

  // src/panel.js
  var elements = /* @__PURE__ */ new Map();
  var ui = (id) => elements.get(id);
  var shadow;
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
        toolbar = document.querySelector(".video-toolbar-right");
        if (toolbar) {
          resize.observe(toolbar);
          resize.observe(toolbar.parentElement);
        }
      }
      const rect = toolbar?.getBoundingClientRect();
      if (!rect?.width || !rect.height) {
        button.style.visibility = "hidden";
        return;
      }
      const origin = host.getBoundingClientRect();
      const x = rect.left - origin.left - 16;
      const y = rect.top - origin.top + rect.height / 2;
      button.style.left = x + "px";
      button.style.top = y + "px";
      button.style.visibility = "visible";
    }
    schedule();
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("loadedmetadata", schedule, true);
    window.navigation?.addEventListener("currententrychange", schedule);
    setInterval(schedule, 1200);
  }
  function mountLauncher(onClick) {
    const host = document.createElement("div");
    host.style.cssText = "all: initial; position: absolute; width: 0; height: 0; inset: 0 auto auto 0; pointer-events: none;";
    shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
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
    const button = document.createElement("button");
    button.type = "button";
    button.id = "bsub-dot";
    button.textContent = "AI 总结";
    button.title = "AI 总结 (Alt + Shift + A)";
    button.addEventListener("click", onClick);
    elements.set(button.id, button);
    shadow.append(style, button);
    document.body.append(host);
    alignLauncher(host, button);
  }
  function mount() {
    const root = document.createElement("div");
    root.id = "bsub-panel-root";
    root.innerHTML = panel_default;
    const style = document.createElement("style");
    style.textContent = panel_default2;
    root.prepend(style);
    elements.set(root.id, root);
    for (const node of root.querySelectorAll("[id]")) elements.set(node.id, node);
    shadow.append(root);
    applyBackgroundMode();
    bindPanelGeometry();
  }
  function status(text, color = "#86868b") {
    const element = ui("bsub-status-text");
    element.textContent = text;
    element.title = text;
    element.style.color = color;
  }
  function showPanel() {
    const panel = ui("bsub-panel");
    panel.classList.add("visible");
    restorePanelPosition(panel);
  }
  var PANEL_WIDTH_KEY = "panel_width";
  var PANEL_HEIGHT_KEY = "panel_height";
  var PANEL_POSITION_KEY = "panel_position";
  function restorePanelPosition(panel) {
    const position = GM_getValue(PANEL_POSITION_KEY, null);
    if (!position || !Number.isFinite(position.left) || !Number.isFinite(position.top)) return;
    panel.style.left = Math.max(0, Math.min(position.left, window.innerWidth - panel.offsetWidth)) + "px";
    panel.style.top = Math.max(0, Math.min(position.top, window.innerHeight - panel.offsetHeight)) + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  }
  function savePanelPosition(panel) {
    const rect = panel.getBoundingClientRect();
    GM_setValue(PANEL_POSITION_KEY, { left: rect.left, top: rect.top });
  }
  function applyBackgroundMode() {
    const root = ui("bsub-panel-root");
    if (!root) return;
    root.classList.toggle("bsub-bg-eco", getBackgroundMode() === BACKGROUND_MODE_ECO);
  }
  function bindPanelGeometry() {
    const panel = ui("bsub-panel");
    const savedWidth = Number(GM_getValue(PANEL_WIDTH_KEY, 380));
    if (Number.isFinite(savedWidth) && savedWidth >= 380 && savedWidth <= 900) {
      panel.style.width = savedWidth + "px";
    }
    const savedHeight = Number(GM_getValue(PANEL_HEIGHT_KEY, 0));
    if (Number.isFinite(savedHeight) && savedHeight >= 160 && savedHeight <= 1200) {
      panel.style.height = savedHeight + "px";
      panel.style.maxHeight = "min(1200px, calc(100vh - 96px))";
      panel.classList.add("bsub-height-adjusted");
    }
    const resizePanel = (edge, rect, delta) => {
      const horizontal = edge === "left" || edge === "right";
      const available = horizontal ? edge === "left" ? rect.right : window.innerWidth - rect.left : edge === "top" ? rect.bottom : window.innerHeight - rect.top;
      const maxSize = Math.max(1, Math.min(
        horizontal ? 900 : 1200,
        horizontal ? window.innerWidth - 48 : window.innerHeight - 16,
        available
      ));
      const minSize = Math.min(horizontal ? 380 : 160, maxSize);
      const startSize = horizontal ? rect.width : rect.height;
      const direction = edge === "left" || edge === "top" ? -1 : 1;
      const size = Math.round(Math.max(minSize, Math.min(maxSize, startSize + direction * delta)));
      if (horizontal) {
        panel.style.width = size + "px";
        panel.style.left = (edge === "left" ? rect.right - size : rect.left) + "px";
        panel.style.right = "auto";
      } else {
        panel.style.height = size + "px";
        panel.style.maxHeight = "min(1200px, calc(100vh - 16px))";
        panel.classList.add("bsub-height-adjusted");
        panel.style.top = (edge === "top" ? rect.bottom - size : rect.top) + "px";
        panel.style.bottom = "auto";
      }
      return size;
    };
    const savePanelSize = (edge, size) => {
      if (edge === "left" || edge === "right") {
        if (size >= 380) GM_setValue(PANEL_WIDTH_KEY, size);
      } else if (size >= 160) {
        GM_setValue(PANEL_HEIGHT_KEY, size);
      }
    };
    panel.querySelectorAll(".bsub-resize").forEach((handle) => {
      const edge = handle.dataset.edge;
      const horizontal = edge === "left" || edge === "right";
      let start2 = null;
      handle.addEventListener("pointerdown", (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        start2 = {
          coordinate: horizontal ? event.clientX : event.clientY,
          rect: panel.getBoundingClientRect(),
          style: panel.style.cssText,
          heightAdjusted: panel.classList.contains("bsub-height-adjusted")
        };
        handle.setPointerCapture(event.pointerId);
      });
      handle.addEventListener("pointermove", (event) => {
        if (!start2 || !handle.hasPointerCapture(event.pointerId)) return;
        resizePanel(edge, start2.rect, (horizontal ? event.clientX : event.clientY) - start2.coordinate);
      });
      handle.addEventListener("pointerup", (event) => {
        if (!start2 || !handle.hasPointerCapture(event.pointerId)) return;
        const size = resizePanel(edge, start2.rect, (horizontal ? event.clientX : event.clientY) - start2.coordinate);
        savePanelSize(edge, size);
        savePanelPosition(panel);
        start2 = null;
      });
      handle.addEventListener("pointercancel", () => {
        if (!start2) return;
        panel.style.cssText = start2.style;
        panel.classList.toggle("bsub-height-adjusted", start2.heightAdjusted);
        start2 = null;
      });
      handle.addEventListener("keydown", (event) => {
        const backward = horizontal ? "ArrowLeft" : "ArrowUp";
        const forward = horizontal ? "ArrowRight" : "ArrowDown";
        if (event.key !== backward && event.key !== forward) return;
        event.preventDefault();
        const size = resizePanel(edge, panel.getBoundingClientRect(), event.key === backward ? -20 : 20);
        savePanelSize(edge, size);
        savePanelPosition(panel);
      });
    });
    const panelBar = ui("bsub-bar");
    let dragStart = null;
    panelBar.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || event.target.closest("#bsub-history-btn, #bsub-line-count, #bsub-bar-actions")) return;
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      dragStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      panelBar.setPointerCapture(event.pointerId);
    });
    panelBar.addEventListener("pointermove", (event) => {
      if (!dragStart || !panelBar.hasPointerCapture(event.pointerId)) return;
      const rect = panel.getBoundingClientRect();
      const left = Math.max(0, Math.min(window.innerWidth - rect.width, dragStart.left + event.clientX - dragStart.x));
      const top = Math.max(0, Math.min(window.innerHeight - rect.height, dragStart.top + event.clientY - dragStart.y));
      panel.style.left = left + "px";
      panel.style.top = top + "px";
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      dragStart.moved = true;
    });
    panelBar.addEventListener("pointerup", () => {
      if (dragStart?.moved) savePanelPosition(panel);
      dragStart = null;
    });
    panelBar.addEventListener("pointercancel", () => {
      dragStart = null;
    });
    window.addEventListener("resize", () => {
      if (panel.classList.contains("visible")) restorePanelPosition(panel);
    });
  }
  var _toastEl = null;
  var _toastTimer = null;
  function showToast(message) {
    if (!_toastEl) {
      _toastEl = document.createElement("div");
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
    const toastBlur = getBackgroundMode() === BACKGROUND_MODE_ECO ? "none" : "blur(10px)";
    _toastEl.style.backdropFilter = toastBlur;
    _toastEl.style.webkitBackdropFilter = toastBlur;
    requestAnimationFrame(() => {
      _toastEl.style.opacity = "1";
    });
    if (_toastTimer) clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => {
      _toastEl.style.opacity = "0";
      _toastTimer = null;
    }, 2e3);
  }

  // src/transcript.js
  function formatTimestamp(seconds) {
    const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor(totalSeconds % 3600 / 60);
    const remainingSeconds = totalSeconds % 60;
    const pad = (value) => String(value).padStart(2, "0");
    return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(remainingSeconds)}` : `${pad(minutes)}:${pad(remainingSeconds)}`;
  }
  function parseTimestamp(timestamp) {
    const parts = timestamp.split(":").map(Number);
    if (parts.length < 2 || parts.length > 3 || parts.some((part) => !Number.isInteger(part) || part < 0)) {
      return null;
    }
    const seconds = parts.pop();
    const minutes = parts.pop();
    if (parts.length && minutes >= 60 || seconds >= 60) return null;
    const hours = parts[0] || 0;
    return hours * 3600 + minutes * 60 + seconds;
  }
  var SUMMARY_HEADING_PROMPT = "请严格按以下格式输出：先在开头用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段展开；每个小标题文字的末尾必须加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记）；不要另写“关键节点”小节。";
  function subtitleToPromptText(json) {
    const body = json?.body || [];
    return body.map((item) => {
      const content = item?.content?.trim();
      if (!content) return "";
      const startTime = item.from;
      return Number.isFinite(startTime) && startTime >= 0 ? `[${formatTimestamp(startTime)}] ${content}` : content;
    }).filter(Boolean).join("\n");
  }
  function makeBigramSet(text) {
    const normalized = String(text || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
    const set = /* @__PURE__ */ new Set();
    for (let i = 0; i < normalized.length - 1; i++) set.add(normalized.slice(i, i + 2));
    return set;
  }
  function annotateHeadingTimestamps(markdown, json) {
    const lines2 = String(markdown || "").split("\n");
    const headingIndexes = [];
    let inCodeFence = false;
    for (let i = 0; i < lines2.length; i++) {
      if (/^\s*```/.test(lines2[i])) {
        inCodeFence = !inCodeFence;
        continue;
      }
      if (!inCodeFence && /^(#{1,6})[ \t]+\S/.test(lines2[i])) headingIndexes.push(i);
    }
    const timestamp = /\[\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*\]/;
    if (headingIndexes.every((i) => timestamp.test(lines2[i]))) return markdown;
    const anchors = (json?.body || []).map((item) => ({
      from: item.from,
      grams: makeBigramSet(item?.content)
    })).filter((anchor) => Number.isFinite(anchor.from) && anchor.from >= 0 && anchor.grams.size);
    if (!anchors.length) return markdown;
    const docFreq = /* @__PURE__ */ new Map();
    anchors.forEach((anchor) => anchor.grams.forEach((gram) => {
      docFreq.set(gram, (docFreq.get(gram) || 0) + 1);
    }));
    const weightOf = (gram) => Math.log((anchors.length + 1) / ((docFreq.get(gram) || 0) + 0.5));
    let previousAnchor = 0;
    headingIndexes.forEach((lineIndex, h) => {
      const line = lines2[lineIndex];
      const existingTime = line.match(timestamp);
      if (existingTime) {
        const seconds = parseTimestamp(existingTime[0].slice(1, -1).replace(/\s/g, ""));
        if (seconds !== null) {
          const found = anchors.findIndex((anchor) => anchor.from >= seconds);
          previousAnchor = found < 0 ? previousAnchor : found;
        }
        return;
      }
      const title = line.replace(/^#{1,6}[ \t]+/, "").replace(/\s+$/, "");
      const nextIndex = h + 1 < headingIndexes.length ? headingIndexes[h + 1] : lines2.length;
      const sectionText = lines2.slice(lineIndex + 1, nextIndex).join("\n").slice(0, 1200);
      const titleGrams = makeBigramSet(title);
      const sectionGrams = makeBigramSet(sectionText);
      let bestIndex = -1;
      let bestScore = 0;
      for (let a = previousAnchor; a < anchors.length; a++) {
        let score = 0;
        for (const gram of anchors[a].grams) {
          if (titleGrams.has(gram)) score += weightOf(gram) * 3;
          if (sectionGrams.has(gram)) score += weightOf(gram);
        }
        if (score > bestScore) {
          bestScore = score;
          bestIndex = a;
        }
      }
      if (bestIndex < 0) bestIndex = previousAnchor;
      lines2[lineIndex] = line.replace(/\s+$/, "") + " [" + formatTimestamp(anchors[bestIndex].from) + "]";
      previousAnchor = bestIndex;
    });
    return lines2.join("\n");
  }

  // src/history.js
  var SUMMARY_HISTORY_KEY = "summary_history_v1";
  var SUMMARY_HISTORY_LIMIT = 20;
  var SUMMARY_HISTORY_MAX_LENGTH = 1e5;
  function readHistory() {
    const stored = GM_getValue(SUMMARY_HISTORY_KEY, []);
    if (!Array.isArray(stored)) return [];
    const unique = /* @__PURE__ */ new Map();
    for (const entry of stored) {
      if (typeof entry?.summary !== "string" || typeof entry.videoKey !== "string" || !historyVideoUrl(entry.videoKey)) continue;
      const videoKey = entry.videoKey.replace(/-p1$/, "");
      if (!unique.has(videoKey)) unique.set(videoKey, { ...entry, videoKey });
    }
    return [...unique.values()];
  }
  function write(next) {
    try {
      GM_setValue(SUMMARY_HISTORY_KEY, next.slice(0, SUMMARY_HISTORY_LIMIT));
      return true;
    } catch {
      showToast("历史记录写入失败");
      return false;
    }
  }
  function saveSummary(videoKey, title, summary2) {
    if (!videoKey || !summary2 || summary2.length > SUMMARY_HISTORY_MAX_LENGTH) return false;
    try {
      const previous = readHistory().filter((entry) => entry.videoKey !== videoKey);
      return write([{ videoKey, title, summary: summary2, updatedAt: Date.now() }, ...previous]);
    } catch {
      return false;
    }
  }
  function savedSummary(videoKey) {
    try {
      return videoKey && readHistory().find((entry) => entry.videoKey === videoKey)?.summary || "";
    } catch {
      showToast("读取历史记录失败");
      return "";
    }
  }
  function removeSummaryFromHistory(videoKey) {
    return write(readHistory().filter((entry) => entry.videoKey !== videoKey));
  }
  var onCurrentChange;
  function bindHistory(onChange) {
    onCurrentChange = onChange;
    ui("bsub-history-btn").addEventListener("click", () => {
      setHistoryVisible(!ui("bsub-panel").classList.contains("bsub-show-history"));
    });
  }
  function setHistoryVisible(visible) {
    const panel = ui("bsub-panel");
    const list = ui("bsub-history");
    const button = ui("bsub-history-btn");
    if (!panel || !list || !button) return;
    panel.classList.toggle("bsub-show-history", visible);
    button.setAttribute("aria-expanded", String(visible));
    list.style.display = visible ? "block" : "none";
    if (!visible) return;
    list.style.top = ui("bsub-bar").offsetHeight + "px";
    renderSummaryHistory();
  }
  function renderSummaryHistory() {
    const list = ui("bsub-history");
    if (!list) return;
    list.replaceChildren();
    const entries = readHistory().slice(0, SUMMARY_HISTORY_LIMIT).map((entry) => ({ entry, url: historyVideoUrl(entry?.videoKey) })).filter((item) => item.url && typeof item.entry.summary === "string");
    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "bsub-history-empty";
      empty.textContent = "暂无历史记录";
      list.appendChild(empty);
      return;
    }
    const toolbar = document.createElement("div");
    toolbar.className = "bsub-history-toolbar";
    const count = document.createElement("span");
    count.className = "bsub-history-count";
    count.textContent = `共 ${entries.length} 条`;
    const clearAll = document.createElement("button");
    clearAll.type = "button";
    clearAll.className = "bsub-history-clear";
    clearAll.textContent = "清空全部";
    let armed = false;
    let armTimer = null;
    const disarm = () => {
      armed = false;
      clearTimeout(armTimer);
      armTimer = null;
      clearAll.classList.remove("armed");
      clearAll.textContent = "清空全部";
    };
    clearAll.addEventListener("click", () => {
      if (!armed) {
        armed = true;
        clearAll.classList.add("armed");
        clearAll.textContent = "确认清空全部？";
        armTimer = setTimeout(disarm, 3e3);
        return;
      }
      const currentKey = currentVideo().key;
      const hadCurrent = !!currentKey && entries.some((item) => item.entry.videoKey === currentKey);
      disarm();
      if (!write([])) return;
      if (hadCurrent) onCurrentChange("");
      renderSummaryHistory();
      showToast("已清空全部历史记录");
    });
    toolbar.append(count, clearAll);
    list.appendChild(toolbar);
    const fragment = document.createDocumentFragment();
    entries.forEach(({ entry, url }) => {
      const item = document.createElement("div");
      item.className = "bsub-history-item";
      const link = document.createElement("a");
      link.className = "bsub-history-link";
      link.href = url;
      const title = document.createElement("span");
      title.className = "bsub-history-title";
      title.textContent = typeof entry.title === "string" && entry.title.trim() ? entry.title : entry.videoKey;
      const date = document.createElement("span");
      date.className = "bsub-history-date";
      const time = new Date(entry.updatedAt);
      date.textContent = Number.isFinite(time.getTime()) ? time.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
      link.append(title, date);
      link.addEventListener("click", (event) => {
        if (entry.videoKey !== currentVideo().key || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setHistoryVisible(false);
        onCurrentChange(entry.summary);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "bsub-history-remove";
      remove.title = "删除这条历史记录";
      remove.setAttribute("aria-label", "删除这条历史记录");
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!removeSummaryFromHistory(entry.videoKey)) return;
        if (entry.videoKey === currentVideo().key) onCurrentChange("");
        renderSummaryHistory();
        showToast("已删除这条历史记录");
      });
      item.append(link, remove);
      fragment.appendChild(item);
    });
    list.appendChild(fragment);
  }

  // src/player.js
  var SUBTITLE_FOLLOW_KEY = "subtitle_follow";
  var lines = [];
  var activeIndex = -1;
  var follow = true;
  var videoListener;
  var view = "summary";
  var timeline = [];
  function subtitleHint(player) {
    if (!player || !player.querySelector("video")?.readyState) return null;
    const button = player.querySelector(".bpx-player-ctrl-subtitle");
    const volume = player.querySelector(".bpx-player-ctrl-volume");
    const hasBox = (el) => el && el.offsetWidth > 0 && el.offsetHeight > 0;
    if (hasBox(button) && !button.hidden && button.getAttribute("aria-disabled") !== "true") {
      if (getComputedStyle(button).visibility === "visible") return true;
      if (!volume || getComputedStyle(volume).visibility !== "visible") return null;
    }
    if (player.clientWidth < 640 || !hasBox(volume)) return null;
    const others = player.querySelectorAll(".bpx-player-ctrl-playbackrate, .bpx-player-ctrl-quality, .bpx-player-ctrl-setting");
    if (![...others].some(hasBox)) return null;
    return false;
  }
  function watchSubtitleHint(onChange) {
    let lastPlayer, lastUrl, lastSource, missingSince;
    let hint = null;
    function publish(value) {
      if (hint === value) return;
      hint = value;
      onChange(value);
    }
    function check() {
      if (document.hidden) return;
      const player = document.querySelector("#bilibili-player .bpx-player-container, .bpx-player-container");
      const source = player?.querySelector("video")?.currentSrc;
      if (player !== lastPlayer || lastUrl !== location.href || source !== lastSource) {
        lastPlayer = player;
        lastUrl = location.href;
        lastSource = source;
        missingSince = null;
        publish(null);
      }
      const value = subtitleHint(player);
      if (value !== false) {
        missingSince = null;
        if (value === true) publish(true);
        return;
      }
      missingSince ?? (missingSince = performance.now());
      if (performance.now() - missingSince >= 1500) publish(false);
    }
    check();
    setInterval(check, 1600);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("popstate", check);
    window.navigation?.addEventListener("currententrychange", check);
  }
  function setLines(body) {
    setPanelView("summary");
    lines = body;
    timeline = body.flatMap(({ from }, index) => from === null ? [] : [{ from, index }]).sort((a, b) => a.from - b.from);
    ui("bsub-lines-list").replaceChildren();
    activeIndex = -1;
  }
  function getActiveVideo() {
    const primary = document.querySelector(".bpx-player-video-wrap video, #bilibili-player video");
    if (primary) return primary;
    const videos = [...document.querySelectorAll("video")];
    return videos.find((item) => Number.isFinite(item.duration) && item.duration > 0) || videos[0] || null;
  }
  function seekVideoTo(seconds) {
    const video2 = getActiveVideo();
    if (!video2) return false;
    const seek = () => {
      const duration = Number(video2.duration);
      video2.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(seconds, Math.max(duration - 0.05, 0)) : seconds;
    };
    if (video2.readyState === 0) video2.addEventListener("loadedmetadata", seek, { once: true });
    else seek();
    return true;
  }
  function renderSubtitleLines() {
    const list = ui("bsub-lines-list");
    if (!list) return;
    if (list.childElementCount) return;
    activeIndex = -1;
    const countEl = ui("bsub-lines-count");
    if (countEl) countEl.textContent = lines.length ? `字幕 ${lines.length} 行` : "暂无字幕";
    if (!lines.length) {
      const empty = document.createElement("div");
      empty.className = "bsub-history-empty";
      empty.textContent = "暂无字幕";
      list.appendChild(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    lines.forEach((line, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "bsub-line";
      row.dataset.index = String(index);
      if (line.from !== null) row.dataset.start = String(line.from);
      row.title = "跳转到该时间点";
      const time = document.createElement("span");
      time.className = "bsub-line-time";
      time.textContent = line.from !== null ? formatTimestamp(line.from) : "--:--";
      const text = document.createElement("span");
      text.className = "bsub-line-text";
      text.textContent = line.content;
      row.append(time, text);
      fragment.appendChild(row);
    });
    list.appendChild(fragment);
  }
  function setActiveSubtitleLine(index, scroll = true) {
    const list = ui("bsub-lines-list");
    if (!list || index === activeIndex) return;
    const previous = list.children[activeIndex];
    if (previous) previous.classList.remove("active");
    activeIndex = index;
    if (index < 0) return;
    const row = list.children[index];
    if (!row) return;
    row.classList.add("active");
    if (scroll && follow) row.scrollIntoView({ block: "nearest" });
  }
  function findSubtitleIndexAt(currentTime) {
    const target = currentTime + 0.25;
    let low = 0;
    let high = timeline.length;
    while (low < high) {
      const mid = low + high >>> 1;
      if (timeline[mid].from <= target) low = mid + 1;
      else high = mid;
    }
    return timeline[low - 1]?.index ?? -1;
  }
  function handlePlaybackTime() {
    const panel = ui("bsub-panel");
    if (!panel || !panel.classList.contains("visible") || view !== "lines") return;
    if (videoListener) setActiveSubtitleLine(findSubtitleIndexAt(videoListener.video.currentTime));
  }
  function detachSubtitleFollow() {
    const entry = videoListener;
    if (entry) entry.video.removeEventListener("timeupdate", entry.handler);
    videoListener = null;
  }
  function attachSubtitleFollow() {
    detachSubtitleFollow();
    const video2 = getActiveVideo();
    if (!video2) return;
    const handler = () => handlePlaybackTime();
    video2.addEventListener("timeupdate", handler);
    videoListener = { video: video2, handler };
    handlePlaybackTime();
  }
  function updateSubtitleFollowButton() {
    const button = ui("bsub-lines-follow");
    if (!button) return;
    button.setAttribute("aria-pressed", String(follow));
    button.textContent = follow ? "自动滚动" : "已暂停自动滚动";
  }
  function setPanelView(next) {
    const panel = ui("bsub-panel");
    const button = ui("bsub-subtitles-btn");
    if (!panel) return;
    view = next === "lines" ? "lines" : "summary";
    panel.classList.toggle("bsub-view-lines", view === "lines");
    if (button) button.setAttribute("aria-pressed", String(view === "lines"));
    if (view === "lines") {
      setHistoryVisible(false);
      renderSubtitleLines();
      updateSubtitleFollowButton();
      attachSubtitleFollow();
    } else {
      detachSubtitleFollow();
    }
  }
  function bindPlayer(onLoad) {
    ui("bsub-content").addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const timestamp = event.target.closest(".bsub-timestamp");
      if (!timestamp) return;
      event.preventDefault();
      event.stopPropagation();
      const seekSeconds = Number(timestamp.dataset.videoTime);
      if (!Number.isFinite(seekSeconds) || !seekVideoTo(seekSeconds)) {
        showToast("未找到视频播放器，请确认视频正在播放");
        return;
      }
      showToast(`已跳转到 ${formatTimestamp(seekSeconds)}`);
    });
    follow = GM_getValue(SUBTITLE_FOLLOW_KEY, true) !== false;
    updateSubtitleFollowButton();
    ui("bsub-subtitles-btn").addEventListener("click", () => {
      if (view === "lines") {
        setPanelView("summary");
        return;
      }
      if (!lines.length) {
        onLoad();
        return;
      }
      setPanelView("lines");
    });
    ui("bsub-lines-follow").addEventListener("click", () => {
      follow = !follow;
      GM_setValue(SUBTITLE_FOLLOW_KEY, follow);
      updateSubtitleFollowButton();
      if (follow) handlePlaybackTime();
    });
    ui("bsub-lines-list").addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const row = event.target.closest(".bsub-line");
      if (!row) return;
      const start2 = Number(row.dataset.start);
      if (!Number.isFinite(start2)) return;
      if (!seekVideoTo(start2)) {
        showToast("未找到视频播放器，请确认视频正在播放");
        return;
      }
      setActiveSubtitleLine(Number(row.dataset.index));
      showToast(`已跳转到 ${formatTimestamp(start2)}`);
    });
  }

  // src/chat.js
  function extractAIText(payload) {
    const choice = payload?.choices?.[0];
    const content = choice?.delta?.content ?? choice?.message?.content ?? choice?.text ?? payload?.content ?? "";
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part) => typeof part === "string" ? part : part?.text || "").join("");
  }
  function extractAIError(payload) {
    const error = payload?.error;
    if (error) {
      if (typeof error === "string") return error;
      return error.message || error.msg || error.code || "未知错误";
    }
    if (!payload?.choices && payload?.code !== void 0 && Number(payload.code) !== 0) {
      return payload.message || payload.msg || `错误码 ${payload.code}`;
    }
    return "";
  }
  async function readAIResponse(response, onProgress) {
    let text = "";
    let finished = false;
    function consume(payload) {
      const error = extractAIError(payload);
      if (error) throw new Error("模型服务返回错误：" + error);
      const choice = payload?.choices?.[0];
      const delta = extractAIText(payload);
      if (delta) {
        text += delta;
        onProgress(delta);
      }
      const reason = choice?.finish_reason;
      if (reason === "length") throw new Error("已达到模型输出上限");
      if (reason === "content_filter") throw new Error("模型服务终止了输出");
      if (reason === "stop") finished = true;
    }
    if (!response.body) {
      consume(await response.json());
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let format;
      let done = false;
      try {
        while (!done) {
          const part = await reader.read();
          buffer += decoder.decode(part.value, { stream: !part.done });
          if (!format && buffer.trim()) {
            format = buffer.trimStart().startsWith("{") ? "json" : "sse";
          }
          if (format === "json") {
            if (part.done) consume(JSON.parse(buffer));
          } else {
            const lines2 = buffer.split(/\r?\n/);
            buffer = part.done ? "" : lines2.pop();
            for (const line of lines2) {
              const value = line.trim();
              if (!value || /^(?:event|id|retry)?:/.test(value)) continue;
              const data = value.replace(/^data:\s*/, "");
              if (!data) continue;
              if (data === "[DONE]") {
                done = true;
                break;
              }
              consume(JSON.parse(data));
            }
          }
          if (part.done) break;
        }
        if (format === "sse" && !done && !finished) throw new Error("模型响应中断");
      } finally {
        reader.cancel().catch(() => {
        });
        reader.releaseLock();
      }
    }
    if (!text.trim()) throw new Error("模型未返回总结内容");
    return text;
  }
  function normalizeApiUrl(value) {
    let url = typeof value === "string" ? value.trim() : "";
    if (!url) return "";
    url = url.replace(/^["'<`\s]+|["'>`\s]+$/g, "");
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
    return url.replace(/\/+$/, "");
  }
  function apiErrorMessage(status2, serverMessage) {
    const message = typeof serverMessage === "string" ? serverMessage.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    const detail = message ? `（服务端返回：${message}）` : "";
    if (status2 === 401 || status2 === 403) {
      return `API Key 无效或无权限（HTTP ${status2}），请检查设置里的 Key 是否与当前 API URL 配套${detail}`;
    }
    if (status2 === 404) {
      return `接口地址不存在（HTTP 404），请检查 API URL 是否完整，通常以 /chat/completions 结尾${detail}`;
    }
    if (status2 === 429) {
      return `请求过于频繁（HTTP 429），请稍后再试${detail}`;
    }
    if (status2 >= 500) {
      return `模型服务暂时不可用（HTTP ${status2}），请稍后重试${detail}`;
    }
    return message ? `${message}（HTTP ${status2}）` : `HTTP ${status2}`;
  }
  async function requestAISummary(config, requestBody, signal, onProgress) {
    const apiUrl = normalizeApiUrl(config.apiUrl);
    if (!apiUrl) throw new Error("未配置 API URL");
    let response;
    try {
      response = await fetch(apiUrl, {
        signal,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + config.apiKey,
          "Accept": "text/event-stream, application/json"
        },
        body: JSON.stringify(requestBody)
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new Error("无法连接模型服务：请检查网络是否可用，或确认该接口允许来自 bilibili.com 的跨域请求（CORS）。原始错误：" + (error?.message || "网络错误"));
    }
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      let serverMessage = "";
      try {
        const errorData = JSON.parse(errorText);
        serverMessage = errorData?.error?.message || errorData?.message || "";
      } catch (_) {
        serverMessage = errorText;
      }
      throw new Error(apiErrorMessage(response.status, serverMessage));
    }
    return readAIResponse(response, onProgress);
  }

  // src/settings.js
  var draft;
  var connection;
  var afterSave;
  var resume;
  function bindSettings(onSave) {
    afterSave = onSave;
    ui("bsub-gear").addEventListener("click", () => {
      openSettings();
    });
    ui("bsub-settings-cancel").addEventListener("click", closeSettings);
    ui("bsub-settings-save").addEventListener("click", saveSettings);
    ui("bsub-settings-test").addEventListener("click", testApiConnection);
    ui("bsub-settings-overlay").addEventListener("click", (e) => {
      if (e.target.id === "bsub-settings-overlay") closeSettings();
    });
    const templateSelect = ui("bsub-prompt-template");
    const promptInput = ui("bsub-ai-prompt");
    templateSelect.addEventListener("change", () => {
      commitPromptDraft();
      selectPrompt(templateSelect.value);
    });
    promptInput.addEventListener("input", updatePromptToolsState);
    ui("bsub-prompt-save-as").addEventListener("click", savePromptAsNew);
    ui("bsub-prompt-reset").addEventListener("click", resetPromptToDefault);
    ui("bsub-prompt-delete").addEventListener("click", deletePromptEntry);
    for (const id of ["bsub-ai-url", "bsub-ai-key", "bsub-ai-model", "bsub-forget-key"]) {
      ui(id).addEventListener("input", cancelConnection);
    }
  }
  function selectPrompt(key) {
    disarmPromptDelete();
    const entry = resolvePromptEntry(draft, key) || resolvePromptEntry(draft, "general");
    draft.active = entry.key;
    renderPromptSelect(draft, entry.key);
    ui("bsub-ai-prompt").value = entry.prompt;
    updatePromptToolsState();
  }
  var promptDeleteTimer = null;
  function renderPromptSelect(library, selectedKey) {
    const select = ui("bsub-prompt-template");
    if (!select) return;
    const key = resolvePromptEntry(library, selectedKey) ? selectedKey : "general";
    select.textContent = "";
    const builtinGroup = document.createElement("optgroup");
    builtinGroup.label = "内置模板";
    Object.entries(PROMPT_TEMPLATES).forEach(([id, template]) => {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = template.label + (Object.prototype.hasOwnProperty.call(library.overrides, id) ? "（已修改）" : "");
      builtinGroup.appendChild(option);
    });
    select.appendChild(builtinGroup);
    if (library.custom.length) {
      const customGroup = document.createElement("optgroup");
      customGroup.label = "自定义提示词";
      library.custom.forEach((item) => {
        const option = document.createElement("option");
        option.value = "custom:" + item.id;
        option.textContent = item.name;
        customGroup.appendChild(option);
      });
      select.appendChild(customGroup);
    }
    select.value = key;
  }
  function disarmPromptDelete() {
    clearTimeout(promptDeleteTimer);
    promptDeleteTimer = null;
    const deleteButton = ui("bsub-prompt-delete");
    if (!deleteButton || !deleteButton.classList.contains("armed")) return;
    deleteButton.classList.remove("armed");
    deleteButton.textContent = "删除";
  }
  function updatePromptToolsState() {
    const promptInput = ui("bsub-ai-prompt");
    const resetButton = ui("bsub-prompt-reset");
    const deleteButton = ui("bsub-prompt-delete");
    if (!promptInput || !resetButton || !deleteButton) return;
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    const isCustom = !!entry && entry.kind === "custom";
    const original = !entry ? "" : entry.kind === "builtin" ? PROMPT_TEMPLATES[entry.id].prompt : entry.prompt;
    const differs = !!entry && promptInput.value.trim() !== original.trim();
    resetButton.disabled = !entry || isCustom || !differs;
    deleteButton.disabled = !isCustom;
    if (!isCustom) disarmPromptDelete();
  }
  function commitPromptDraft() {
    const promptInput = ui("bsub-ai-prompt");
    if (!promptInput) return false;
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    if (!entry) return false;
    const text = normalizePromptText(promptInput.value);
    if (!text || text === entry.prompt) return false;
    if (entry.kind === "builtin") {
      if (text === PROMPT_TEMPLATES[entry.id].prompt.trim()) delete library.overrides[entry.id];
      else library.overrides[entry.id] = text;
    } else {
      const item = library.custom.find((row) => row.id === entry.id);
      if (!item) return false;
      item.prompt = text;
    }
    return true;
  }
  function savePromptAsNew() {
    const promptInput = ui("bsub-ai-prompt");
    if (!promptInput) return;
    const library = draft;
    if (library.custom.length >= PROMPT_CUSTOM_LIMIT) {
      showToast(`最多可保存 ${PROMPT_CUSTOM_LIMIT} 条自定义提示词`);
      return;
    }
    const text = normalizePromptText(promptInput.value);
    if (!text) {
      showToast("请先填写提示词");
      return;
    }
    const entry = resolvePromptEntry(library, library.active);
    let name = null;
    try {
      name = window.prompt("为这条提示词起个名字", entry && entry.name || "自定义提示词");
    } catch (error) {
      name = "";
    }
    if (name === null) return;
    const item = {
      id: createPromptId(),
      name: normalizePromptName(name) || `提示词 ${library.custom.length + 1}`,
      prompt: text
    };
    library.custom.push(item);
    selectPrompt("custom:" + item.id);
    showToast("已添加，保存设置后生效");
  }
  function resetPromptToDefault() {
    delete draft.overrides[draft.active];
    selectPrompt(draft.active);
  }
  function deletePromptEntry() {
    const deleteButton = ui("bsub-prompt-delete");
    const promptInput = ui("bsub-ai-prompt");
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    if (!deleteButton || !promptInput || !entry || entry.kind !== "custom") return;
    if (!deleteButton.classList.contains("armed")) {
      deleteButton.classList.add("armed");
      deleteButton.textContent = "确认删除？";
      clearTimeout(promptDeleteTimer);
      promptDeleteTimer = setTimeout(disarmPromptDelete, 3e3);
      return;
    }
    disarmPromptDelete();
    library.custom = library.custom.filter((row) => row.id !== entry.id);
    selectPrompt("general");
  }
  function openSettings(onConfigured) {
    resume = onConfigured;
    ui("bsub-settings-save").textContent = resume ? "保存并生成" : "保存";
    const c = getAIConfig();
    draft = getPromptLibrary();
    ui("bsub-ai-url").value = c.apiUrl;
    const key = ui("bsub-ai-key");
    key.value = "";
    key.placeholder = c.apiKey ? "已保存，留空沿用" : "输入 API 密钥";
    ui("bsub-forget-key").checked = false;
    ui("bsub-forget-key").parentElement.hidden = !c.apiKey;
    ui("bsub-ai-model").value = c.model;
    ui("bsub-subtitle-preference").value = c.subtitlePreference;
    ui("bsub-bg-mode").value = getBackgroundMode();
    selectPrompt(draft.active);
    ui("bsub-settings-overlay").classList.add("visible");
    (c.apiKey ? ui("bsub-ai-url") : key).focus();
  }
  function cancelResume() {
    resume = null;
    ui("bsub-settings-save").textContent = "保存";
  }
  function closeSettings() {
    cancelResume();
    cancelConnection();
    disarmPromptDelete();
    ui("bsub-ai-key").value = "";
    ui("bsub-settings-overlay").classList.remove("visible");
    draft = null;
  }
  function readConnection() {
    const saved = getAIConfig();
    const apiUrl = normalizeApiUrl(ui("bsub-ai-url").value);
    let apiKey = ui("bsub-ai-key").value.trim();
    if (!apiKey && saved.apiKey && !ui("bsub-forget-key").checked) {
      if (apiUrl !== normalizeApiUrl(saved.apiUrl)) {
        throw new Error("地址已更改，请输入新密钥或勾选清除已存密钥");
      }
      apiKey = saved.apiKey;
    }
    if (apiUrl && !/^https?:$/.test(new URL(apiUrl).protocol)) throw new Error("请填写 HTTP 或 HTTPS 地址");
    return { apiUrl, apiKey, model: ui("bsub-ai-model").value.trim() };
  }
  function cancelConnection() {
    connection?.abort();
    connection = null;
    ui("bsub-settings-test").disabled = false;
    ui("bsub-settings-test").textContent = "测试连接";
    ui("bsub-settings-test-result").textContent = "";
  }
  async function testApiConnection() {
    const button = ui("bsub-settings-test");
    const result = ui("bsub-settings-test-result");
    const controller = new AbortController();
    connection = controller;
    const timer = setTimeout(() => controller.abort(), 2e4);
    button.disabled = true;
    button.textContent = "正在测试…";
    result.textContent = "";
    try {
      const config = readConnection();
      if (!config.apiUrl || !config.apiKey || !config.model) throw new Error("请填写地址、密钥和模型");
      await requestAISummary(config, {
        model: config.model,
        messages: [{ role: "user", content: "Reply with OK" }],
        max_tokens: 16,
        stream: true
      }, controller.signal, () => {
      });
      if (connection !== controller) return;
      result.textContent = "连接成功";
      result.style.color = "#34c759";
    } catch (error) {
      if (connection !== controller) return;
      result.textContent = controller.signal.aborted ? "连接超时" : error.message;
      result.style.color = "#ff3b30";
    } finally {
      clearTimeout(timer);
      if (connection === controller) {
        connection = null;
        button.disabled = false;
        button.textContent = "测试连接";
      }
    }
  }
  function saveSettings() {
    const previous = getAIConfig();
    const subtitlePreference = ui("bsub-subtitle-preference").value;
    try {
      const config = readConnection();
      if (resume && (!config.apiKey || !config.apiUrl || !config.model)) {
        throw new Error("请填写地址、密钥和模型");
      }
      commitPromptDraft();
      savePromptLibrary(draft);
      saveAIConfig({ ...config, subtitlePreference, prompt: resolvePromptEntry(draft, draft.active).prompt });
      GM_setValue(BACKGROUND_MODE_KEY, ui("bsub-bg-mode").value);
    } catch (error) {
      showToast("保存失败：" + error.message);
      return;
    }
    const onConfigured = resume;
    closeSettings();
    applyBackgroundMode();
    showToast("已保存");
    afterSave(previous.subtitlePreference !== subtitlePreference);
    onConfigured?.();
  }

  // src/wbi.js
  var WBI_MIXIN_KEY_ENC_TAB = [
    46,
    47,
    18,
    2,
    53,
    8,
    23,
    32,
    15,
    50,
    10,
    31,
    58,
    3,
    45,
    35,
    27,
    43,
    5,
    49,
    33,
    9,
    42,
    19,
    29,
    28,
    14,
    39,
    12,
    38,
    41,
    13,
    37,
    48,
    7,
    16,
    24,
    55,
    40,
    61,
    26,
    17,
    0,
    1,
    60,
    51,
    30,
    4,
    22,
    25,
    54,
    21,
    56,
    59,
    6,
    63,
    57,
    62,
    11,
    36,
    20,
    34,
    44,
    52
  ];
  function md5Hex(text) {
    const bytes = new TextEncoder().encode(String(text));
    const total = ((bytes.length + 8 >> 6) + 1) * 64;
    const buffer = new Uint8Array(total);
    buffer.set(bytes);
    buffer[bytes.length] = 128;
    const view2 = new DataView(buffer.buffer);
    const bitLength = bytes.length * 8;
    view2.setUint32(total - 8, bitLength >>> 0, true);
    view2.setUint32(total - 4, Math.floor(bitLength / 4294967296) >>> 0, true);
    const shifts = [
      7,
      12,
      17,
      22,
      7,
      12,
      17,
      22,
      7,
      12,
      17,
      22,
      7,
      12,
      17,
      22,
      5,
      9,
      14,
      20,
      5,
      9,
      14,
      20,
      5,
      9,
      14,
      20,
      5,
      9,
      14,
      20,
      4,
      11,
      16,
      23,
      4,
      11,
      16,
      23,
      4,
      11,
      16,
      23,
      4,
      11,
      16,
      23,
      6,
      10,
      15,
      21,
      6,
      10,
      15,
      21,
      6,
      10,
      15,
      21,
      6,
      10,
      15,
      21
    ];
    const k = new Uint32Array(64);
    for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    let a0 = 1732584193, b0 = 4023233417, c0 = 2562383102, d0 = 271733878;
    const m = new Uint32Array(16);
    for (let offset = 0; offset < total; offset += 64) {
      for (let i = 0; i < 16; i++) m[i] = view2.getUint32(offset + i * 4, true);
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) {
          f = b & c | ~b & d;
          g = i;
        } else if (i < 32) {
          f = d & b | ~d & c;
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          f = b ^ c ^ d;
          g = (3 * i + 5) % 16;
        } else {
          f = c ^ (b | ~d);
          g = 7 * i % 16;
        }
        f = f + a + k[i] + m[g] >>> 0;
        const rotated = (f << shifts[i] | f >>> 32 - shifts[i]) >>> 0;
        a = d;
        d = c;
        c = b;
        b = b + rotated >>> 0;
      }
      a0 = a0 + a >>> 0;
      b0 = b0 + b >>> 0;
      c0 = c0 + c >>> 0;
      d0 = d0 + d >>> 0;
    }
    let hex = "";
    [a0, b0, c0, d0].forEach((word) => {
      for (let i = 0; i < 4; i++) hex += (word >>> i * 8 & 255).toString(16).padStart(2, "0");
    });
    return hex;
  }
  function computeWbiMixinKey(imgKey, subKey) {
    const orig = imgKey + subKey;
    return WBI_MIXIN_KEY_ENC_TAB.map((index) => orig[index] || "").join("").slice(0, 32);
  }
  var wbiMixinKeyCache = null;
  async function getWbiMixinKey(signal) {
    if (wbiMixinKeyCache && Date.now() - wbiMixinKeyCache.at < 10 * 60 * 1e3) {
      return wbiMixinKeyCache.key;
    }
    const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { signal, credentials: "include" });
    if (!response.ok) throw new Error("WBI 密钥请求失败: HTTP " + response.status);
    const json = await response.json();
    const imgUrl = json?.data?.wbi_img?.img_url || "";
    const subUrl = json?.data?.wbi_img?.sub_url || "";
    const pick = (value) => String(value).split("/").pop().split(".")[0];
    const imgKey = pick(imgUrl);
    const subKey = pick(subUrl);
    if (!imgKey || !subKey) throw new Error("未获取到 WBI 密钥");
    const key = computeWbiMixinKey(imgKey, subKey);
    wbiMixinKeyCache = { key, at: Date.now() };
    return key;
  }
  function signWbiQuery(params, mixinKey) {
    const allParams = Object.assign({}, params, { wts: Math.floor(Date.now() / 1e3) });
    const query = Object.keys(allParams).sort().map((key) => {
      const value = String(allParams[key]).replace(/[!'()*]/g, "");
      return encodeURIComponent(key) + "=" + encodeURIComponent(value);
    }).join("&");
    return query + "&w_rid=" + md5Hex(query + mixinKey);
  }

  // src/player-fallback.js
  function isSubtitleUrl(value) {
    try {
      const url = new URL(value?.url || value, location.href);
      return /^(?:aisubtitle|subtitle)\.hdslb\.com$/i.test(url.hostname);
    } catch {
      return false;
    }
  }
  function listen(receive) {
    const page = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
    const originalFetch = page.fetch;
    const xhr = page.XMLHttpRequest.prototype;
    const originalOpen = xhr.open;
    const pending = /* @__PURE__ */ new Map();
    let active2 = true;
    function wrappedFetch(...args) {
      const promise = originalFetch.apply(this, args);
      if (active2 && isSubtitleUrl(args[0])) {
        promise.then((response) => active2 && response.ok && response.clone().json()).then((json) => {
          if (active2 && json) receive(json);
        }).catch(() => {
        });
      }
      return promise;
    }
    function wrappedOpen(method, url, ...rest) {
      const result = originalOpen.call(this, method, url, ...rest);
      if (pending.has(this)) {
        this.removeEventListener("load", pending.get(this));
        pending.delete(this);
      }
      if (active2 && isSubtitleUrl(url)) {
        const onLoad = () => {
          pending.delete(this);
          if (!active2 || this.status !== 200) return;
          try {
            receive(this.responseType === "json" ? this.response : JSON.parse(this.responseText));
          } catch {
          }
        };
        pending.set(this, onLoad);
        this.addEventListener("load", onLoad, { once: true });
      }
      return result;
    }
    function dispose() {
      active2 = false;
      if (page.fetch === wrappedFetch) page.fetch = originalFetch;
      if (xhr.open === wrappedOpen) xhr.open = originalOpen;
      for (const [request, handler] of pending) request.removeEventListener("load", handler);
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
    subtitleBtn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    subtitleBtn.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false, relatedTarget: document.body }));
    const player = subtitleBtn.closest(".bpx-player-container");
    if (player && !player.matches(":hover")) {
      player.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false, relatedTarget: document.body }));
    }
  }
  function fromPlayer(select, normalize, signal) {
    return new Promise((resolve, reject) => {
      const button = document.querySelector(".bpx-player-ctrl-subtitle");
      if (!button) return reject(new Error("未找到播放器字幕菜单"));
      const pageUrl = location.href;
      let poll;
      let selected;
      let previous;
      const dispose = listen((json) => {
        const subtitle2 = normalize(json);
        if (subtitle2) finish(null, subtitle2);
      });
      const cancel = () => finish(new DOMException("已取消", "AbortError"));
      const timeout = setTimeout(() => finish(new Error("未取得可用字幕")), 15e3);
      signal.addEventListener("abort", cancel, { once: true });
      function finish(error, subtitle2) {
        clearInterval(poll);
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
        dispose();
        if (error) reject(error);
        else resolve(subtitle2);
        if (!button.isConnected || location.href !== pageUrl) return;
        finishSubtitleHover(button);
        if (!selected || selected === previous) return;
        setTimeout(() => {
          if (!button.isConnected || location.href !== pageUrl || !selected.isConnected) return;
          const current = document.querySelector('.bpx-player-ctrl-subtitle-language-item:is(.active, [aria-selected="true"])');
          if (current && current !== selected) return;
          if (previous?.isConnected) previous.click();
          else document.querySelector('.bpx-player-ctrl-subtitle-close-switch[data-action="close"]')?.click();
        }, 250);
      }
      function selectLanguage() {
        const items = document.querySelectorAll(".bpx-player-ctrl-subtitle-language-item[data-lan]");
        const track = select(Array.from(items, (node) => ({ node, lan: node.dataset.lan })));
        if (!track) return false;
        previous = Array.from(items).find((item) => item.matches('.active, [aria-selected="true"]'));
        selected = track.node;
        selected.click();
        return true;
      }
      try {
        button.dispatchEvent(new MouseEvent("mouseenter"));
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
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

  // src/subtitles.js
  function normalizeSubtitle(json) {
    if (!Array.isArray(json?.body)) return null;
    const body = json.body.flatMap((item) => {
      const content = typeof item?.content === "string" ? item.content.trim() : "";
      if (!content) return [];
      const time = item.from == null ? NaN : Number(item.from);
      return [{ content, from: Number.isFinite(time) && time >= 0 ? time : null }];
    });
    return body.length ? { body } : null;
  }
  function pickTrack(tracks, preference) {
    const ai = (item) => /^ai(?:-|$)/i.test(item.lan) || /AI/i.test(item.lan_doc || "");
    if (preference === "ai-zh" || preference === "ai") {
      const chinese = preference === "ai-zh" && tracks.find((item) => item.lan === "ai-zh");
      return chinese || tracks.find(ai) || tracks[0];
    }
    if (preference === "original") return tracks.find((item) => !ai(item)) || tracks[0];
    return tracks[0];
  }
  async function fromApi(video2, preference, signal) {
    const [identity, key] = await Promise.all([
      resolveVideo(video2, signal),
      getWbiMixinKey(signal)
    ]);
    if (!identity) throw new Error("未识别当前视频");
    const query = signWbiQuery({ ...identity, web_location: 1315873 }, key);
    const response = await fetch("https://api.bilibili.com/x/player/wbi/v2?" + query, {
      signal,
      credentials: "include"
    });
    if (!response.ok) throw new Error("字幕接口 HTTP " + response.status);
    const json = await response.json();
    const tracks = json.data?.subtitle?.subtitles?.filter((item) => item?.subtitle_url);
    if (json.code !== 0 || !tracks?.length) throw new Error("未取得字幕地址");
    const track = pickTrack(tracks, preference);
    const file = await fetch(new URL(track.subtitle_url, location.href), { signal });
    if (!file.ok) throw new Error("字幕文件 HTTP " + file.status);
    const subtitle2 = normalizeSubtitle(await file.json());
    if (!subtitle2) throw new Error("字幕文件为空");
    return subtitle2;
  }
  async function loadSubtitles(video2, preference, signal) {
    const direct = new AbortController();
    const cancel = () => direct.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 12e3);
    try {
      return await fromApi(video2, preference, direct.signal);
    } catch (error) {
      direct.abort();
      if (signal.aborted) throw error;
      console.debug("[BiliLens] 改用播放器读取字幕", error.message);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
    return fromPlayer((tracks) => pickTrack(tracks, preference), normalizeSubtitle, signal);
  }

  // src/markdown.js
  function escapeForHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function renderTimestampLinks(html) {
    return html.replace(/\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g, (match, hours, minutes, seconds) => {
      const timestamp = hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
      const seekSeconds = parseTimestamp(timestamp);
      if (seekSeconds === null) return match;
      return `<a href="#" class="bsub-timestamp" data-type="seek" data-video-time="${seekSeconds}" aria-label="跳转至 ${timestamp}">${match}</a>`;
    });
  }
  function renderMarkdown(md) {
    if (!md) return "";
    let text = escapeForHtml(md.replace(/\0/g, ""));
    const codeBlocks = [];
    text = text.replace(/```([\s\S]*?)```/g, (_, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push('<pre class="bsub-md-code"><code>' + code.trim() + "</code></pre>");
      return "\0CODEBLOCK" + idx + "\0";
    });
    text = text.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeBlocks.push('<code class="bsub-md-inline-code">' + code + "</code>") - 1;
      return "\0CODEBLOCK" + idx + "\0";
    });
    const lines2 = text.split("\n");
    const out = [];
    const tableBlocks = [];
    let inUl = false;
    let inOl = false;
    function closeLists() {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
    }
    function splitTableRow(line) {
      const trimmed = line.trim();
      if (!trimmed.includes("|")) return null;
      const row = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
      return row.length ? row : null;
    }
    function tableAlignment(cell) {
      const token = cell.trim();
      if (!/^:?-{3,}:?$/.test(token)) return null;
      if (token.startsWith(":") && token.endsWith(":")) return "center";
      if (token.startsWith(":")) return "left";
      if (token.endsWith(":")) return "right";
      return "";
    }
    function buildTable(header, alignments, rows) {
      const cellHtml = (tag, cell, index) => {
        const align = alignments[index];
        const attr = align ? ' style="text-align:' + align + '"' : "";
        return "<" + tag + attr + ">" + (cell || "") + "</" + tag + ">";
      };
      const headHtml = "<thead><tr>" + header.map((cell, index) => cellHtml("th", cell, index)).join("") + "</tr></thead>";
      const bodyHtml = rows.length ? "<tbody>" + rows.map((row) => "<tr>" + header.map((_, index) => cellHtml("td", row[index], index)).join("") + "</tr>").join("") + "</tbody>" : "";
      return '<table class="bsub-md-table">' + headHtml + bodyHtml + "</table>";
    }
    for (let i = 0; i < lines2.length; i++) {
      let line = lines2[i];
      const headerCells = splitTableRow(line);
      const dividerCells = i + 1 < lines2.length ? splitTableRow(lines2[i + 1]) : null;
      if (headerCells && headerCells.length >= 2 && dividerCells && dividerCells.length === headerCells.length) {
        const alignments = dividerCells.map(tableAlignment);
        if (alignments.every((alignment) => alignment !== null)) {
          const rows = [];
          let next = i + 2;
          while (next < lines2.length) {
            const row = splitTableRow(lines2[next]);
            if (!row) break;
            rows.push(row);
            next++;
          }
          closeLists();
          const tableIndex = tableBlocks.length;
          tableBlocks.push(buildTable(headerCells, alignments, rows));
          out.push("\0TABLE" + tableIndex + "\0");
          i = next - 1;
          continue;
        }
      }
      let m = line.match(/^(#{1,6})\s+(.+)$/);
      if (m) {
        closeLists();
        const level = m[1].length;
        out.push("<h" + level + ' class="bsub-md-h' + level + '">' + m[2] + "</h" + level + ">");
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        closeLists();
        out.push('<hr class="bsub-md-hr">');
        continue;
      }
      if (line.match(/^&gt;\s?/)) {
        closeLists();
        out.push('<blockquote class="bsub-md-quote">' + line.replace(/^&gt;\s?/, "") + "</blockquote>");
        continue;
      }
      if (line.match(/^\s*([-*+]\s+)/)) {
        if (!inUl) {
          closeLists();
          out.push('<ul class="bsub-md-ul">');
          inUl = true;
        }
        out.push("<li>" + line.replace(/^\s*[-*+]\s+/, "") + "</li>");
        continue;
      }
      if (line.match(/^\s*(\d+\.\s+)/)) {
        if (!inOl) {
          closeLists();
          out.push('<ol class="bsub-md-ol">');
          inOl = true;
        }
        out.push("<li>" + line.replace(/^\s*\d+\.\s+/, "") + "</li>");
        continue;
      }
      if (line.trim() === "") {
        closeLists();
        continue;
      }
      closeLists();
      out.push('<p class="bsub-md-p">' + line + "</p>");
    }
    closeLists();
    text = out.join("\n");
    text = text.replace(/\u0000TABLE(\d+)\u0000/g, (_, i) => tableBlocks[parseInt(i)]);
    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
    text = text.replace(/(?<!_)_([^_]+)_(?!_)/g, "<em>$1</em>");
    text = renderTimestampLinks(text);
    text = text.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (_, i) => codeBlocks[parseInt(i)]);
    return text;
  }

  // src/main.js
  var video;
  var subtitle;
  var summary = "";
  var unsaved = false;
  var active;
  var subtitleAvailable = null;
  function updateLauncher() {
    const dot = ui("bsub-dot");
    const missing = subtitleAvailable === false && !subtitle && !active && !summary;
    dot.classList.toggle("generating", !!active);
    dot.classList.toggle("no-subtitle", missing);
    dot.textContent = missing ? "无字幕" : "AI 总结";
    dot.title = missing ? "播放器未显示字幕，可点击查看历史或手动获取" : active || summary ? "查看总结" : "开始 AI 总结 (Alt + Shift + A)";
  }
  function updateControls() {
    updateLauncher();
    const refresh = ui("bsub-refresh");
    refresh.classList.toggle("busy", !!active);
    refresh.title = active ? "停止" : "重新生成";
    refresh.setAttribute("aria-label", refresh.title);
    ui("bsub-actions").hidden = !summary || !!active;
    const clear = ui("bsub-clear-btn");
    clear.textContent = unsaved ? "丢弃草稿" : "清空";
    clear.title = unsaved ? "丢弃本次输出并恢复历史总结" : "清空本视频总结";
    const count = ui("bsub-line-count");
    count.disabled = !subtitle;
    count.classList.toggle("copyable", !!subtitle);
    count.textContent = subtitle ? "字幕 " + subtitle.body.length + " 行" : "字幕";
    count.title = subtitle ? "复制字幕" : "点击字幕图标加载";
  }
  function display(markdown, draft2 = false) {
    summary = markdown;
    unsaved = draft2;
    const content = ui("bsub-content");
    content.classList.remove("streaming");
    const scroll = content.scrollTop;
    content.innerHTML = renderMarkdown(markdown);
    content.scrollTop = scroll;
    updateControls();
  }
  function restore(text) {
    active?.abort();
    active = null;
    setPanelView("summary");
    display(text);
    status(text ? "已恢复历史总结" : "就绪");
  }
  function syncVideo() {
    const next = currentVideo();
    if (video?.route === next.route) return;
    if (video) cancelResume();
    video = next;
    subtitle = null;
    setLines([]);
    setHistoryVisible(false);
    ui("bsub-panel").classList.remove("visible");
    restore(savedSummary(next.key));
    ui("bsub-content").scrollTop = 0;
  }
  function isCurrent(controller) {
    return controller === active && video.route === currentVideo().route;
  }
  function buildRequest(config, subtitle2) {
    return {
      model: config.model,
      messages: [{
        role: "user",
        content: [config.prompt, SUMMARY_HEADING_PROMPT, subtitleToPromptText(subtitle2)].join("\n\n")
      }],
      temperature: 0.7,
      stream: true
    };
  }
  async function run(linesOnly = false) {
    syncVideo();
    if (active) return;
    showPanel();
    setHistoryVisible(false);
    const config = getAIConfig();
    if (!linesOnly && !isAIConfigured(config)) {
      status("请先完成设置");
      const route = video.route;
      openSettings(() => {
        if (currentVideo().route === route && isAIConfigured()) run();
      });
      return;
    }
    const controller = new AbortController();
    active = controller;
    const content = ui("bsub-content");
    let timer;
    let timedOut = false;
    const preview = document.createTextNode("");
    updateControls();
    try {
      if (!subtitle) {
        status("正在获取字幕…");
        const loaded = await loadSubtitles(video, config.subtitlePreference, controller.signal);
        if (!isCurrent(controller)) return;
        controller.signal.throwIfAborted();
        subtitle = loaded;
        setLines(subtitle.body);
        updateControls();
      }
      if (linesOnly) {
        setPanelView("lines");
        status("字幕已加载");
        return;
      }
      setPanelView("summary");
      status("正在生成…");
      const title = document.title;
      content.replaceChildren(preview);
      content.classList.add("streaming");
      content.scrollTop = 0;
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 12e4);
      const text = await requestAISummary(config, buildRequest(config, subtitle), controller.signal, (delta) => {
        if (active !== controller || controller.signal.aborted) return;
        preview.appendData(delta);
      });
      if (!isCurrent(controller)) return;
      controller.signal.throwIfAborted();
      const result = annotateHeadingTimestamps(text, subtitle);
      const saved = saveSummary(video.key, title, result);
      display(result, !saved);
      status(saved ? "已完成" : "已完成，未保存历史", saved ? "#34a759" : "#df8400");
    } catch (error) {
      if (!isCurrent(controller)) return;
      const reason = timedOut ? "生成超时" : controller.signal.aborted ? "已停止" : error.message;
      const partial = preview.data.trim();
      display(partial || summary, !!partial || unsaved);
      status(partial ? "已中断，未保存" : reason, "#df8400");
      if (!summary && !controller.signal.aborted) content.textContent = reason;
      if (summary && reason) showToast(reason);
    } finally {
      clearTimeout(timer);
      if (active === controller) {
        active = null;
        updateControls();
      }
    }
  }
  async function copy(text) {
    if (!text) return;
    try {
      if (typeof GM_setClipboard === "function") await GM_setClipboard(text);
      else await navigator.clipboard.writeText(text);
      showToast("已复制");
    } catch {
      showToast("复制失败，请检查剪贴板权限");
    }
  }
  function downloadSummaryAsMarkdown() {
    if (!summary) return;
    const videoKey = video.key || "bili-lens-summary";
    const blob = new Blob([summary], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${videoKey}-summary.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  function togglePanel() {
    if (!ui("bsub-panel")) initializePanel();
    syncVideo();
    const panel = ui("bsub-panel");
    if (panel.classList.contains("visible")) panel.classList.remove("visible");
    else if (summary || active) showPanel();
    else if (subtitleAvailable === false && !subtitle) {
      showPanel();
      status("无字幕");
      ui("bsub-content").textContent = "播放器未显示字幕。如需尝试获取，请点击上方的重新生成按钮。";
    } else run();
  }
  function bindActions() {
    ui("bsub-close").addEventListener("click", () => ui("bsub-panel").classList.remove("visible"));
    ui("bsub-refresh").addEventListener("click", () => {
      syncVideo();
      if (active) active.abort();
      else run();
    });
    ui("bsub-copy-btn").addEventListener("click", () => copy(summary));
    ui("bsub-download-btn").addEventListener("click", downloadSummaryAsMarkdown);
    ui("bsub-clear-btn").addEventListener("click", () => {
      if (unsaved) return restore(savedSummary(video.key));
      if (removeSummaryFromHistory(video.key)) restore("");
    });
    ui("bsub-line-count").addEventListener("click", () => copy(subtitle?.body.map((line) => line.content).join("\n")));
  }
  function initializePanel() {
    mount();
    bindHistory(restore);
    bindPlayer(() => run(true));
    bindSettings((preferenceChanged) => {
      if (preferenceChanged) {
        active?.abort();
        subtitle = null;
        setLines([]);
      }
      updateControls();
      if (!active && !summary) status("就绪");
    });
    bindActions();
    window.addEventListener("popstate", syncVideo);
    if (window.navigation) {
      window.navigation.addEventListener("currententrychange", syncVideo);
    } else {
      setInterval(() => {
        if (!document.hidden && (active || ui("bsub-panel").classList.contains("visible"))) syncVideo();
      }, 1e3);
    }
    document.addEventListener("visibilitychange", syncVideo);
  }
  function start() {
    mountLauncher(togglePanel);
    watchSubtitleHint((value) => {
      subtitleAvailable = value;
      updateLauncher();
    });
    window.addEventListener("keydown", (event) => {
      if (event.repeat || event.defaultPrevented) return;
      if (ui("bsub-settings-overlay")?.classList.contains("visible")) {
        if (event.key === "Escape") closeSettings();
        return;
      }
      if (event.target?.isContentEditable || event.target?.matches?.("input, textarea, select")) return;
      if (event.altKey && event.shiftKey && event.code === "KeyA") {
        event.preventDefault();
        togglePanel();
      } else if (event.key === "Escape") {
        ui("bsub-panel")?.classList.remove("visible");
      }
    });
  }
  if (window.top === window.self) {
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
  }
})();
