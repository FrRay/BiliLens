function extractAIText(payload) {
    const choice = payload?.choices?.[0];
    const content = choice?.delta?.content
        ?? choice?.message?.content
        ?? choice?.text
        ?? payload?.content
        ?? '';
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('');
}

// 部分兼容接口会用 HTTP 200 返回错误体，这里把错误信息提取出来。
function extractAIError(payload) {
    const error = payload?.error;
    if (error) {
        if (typeof error === 'string') return error;
        return error.message || error.msg || error.code || '未知错误';
    }
    if (!payload?.choices && payload?.code !== undefined && Number(payload.code) !== 0) {
        return payload.message || payload.msg || `错误码 ${payload.code}`;
    }
    return '';
}

async function readAIResponse(response, onProgress) {
    let text = '';
    let finished = false;
    function consume(payload) {
        const error = extractAIError(payload);
        if (error) throw new Error('模型服务返回错误：' + error);
        const choice = payload?.choices?.[0];
        const delta = extractAIText(payload);
        if (delta) {
            text += delta;
            onProgress(delta);
        }
        const reason = choice?.finish_reason;
        if (reason === 'length') throw new Error('已达到模型输出上限');
        if (reason === 'content_filter') throw new Error('模型服务终止了输出');
        if (reason === 'stop') finished = true;
    }

    if (!response.body) {
        consume(await response.json());
    } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let format;
        let done = false;
        try {
            // 兼容忽略 stream 的服务。根据正文识别格式，不依赖 Content-Type。
            while (!done) {
                const part = await reader.read();
                buffer += decoder.decode(part.value, { stream: !part.done });
                if (!format && buffer.trim()) {
                    format = buffer.trimStart().startsWith('{') ? 'json' : 'sse';
                }
                if (format === 'json') {
                    if (part.done) consume(JSON.parse(buffer));
                } else {
                    const lines = buffer.split(/\r?\n/);
                    buffer = part.done ? '' : lines.pop();
                    for (const line of lines) {
                        const value = line.trim();
                        if (!value || /^(?:event|id|retry)?:/.test(value)) continue;
                        const data = value.replace(/^data:\s*/, '');
                        if (!data) continue;
                        if (data === '[DONE]') {
                            done = true;
                            break;
                        }
                        consume(JSON.parse(data));
                    }
                }
                if (part.done) break;
            }
            if (format === 'sse' && !done && !finished) throw new Error('模型响应中断');
        } finally {
            reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }
    if (!text.trim()) throw new Error('模型未返回总结内容');
    return text;
}

// 允许省略协议头，并清掉粘贴时常见的引号、空白与结尾斜杠。
export function normalizeApiUrl(value) {
    let url = typeof value === 'string' ? value.trim() : '';
    if (!url) return '';
    url = url.replace(/^["'<`\s]+|["'>`\s]+$/g, '');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
    return url.replace(/\/+$/, '');
}

// 把 HTTP 状态码翻译成用户可执行的排查提示。
function apiErrorMessage(status, serverMessage) {
    const message = typeof serverMessage === 'string' ? serverMessage.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    const detail = message ? `（服务端返回：${message}）` : '';
    if (status === 401 || status === 403) {
        return `API Key 无效或无权限（HTTP ${status}），请检查设置里的 Key 是否与当前 API URL 配套${detail}`;
    }
    if (status === 404) {
        return `接口地址不存在（HTTP 404），请检查 API URL 是否完整，通常以 /chat/completions 结尾${detail}`;
    }
    if (status === 429) {
        return `请求过于频繁（HTTP 429），请稍后再试${detail}`;
    }
    if (status >= 500) {
        return `模型服务暂时不可用（HTTP ${status}），请稍后重试${detail}`;
    }
    return message ? `${message}（HTTP ${status}）` : `HTTP ${status}`;
}

export async function requestAISummary(config, requestBody, signal, onProgress) {
    const apiUrl = normalizeApiUrl(config.apiUrl);
    if (!apiUrl) throw new Error('未配置 API URL');

    let response;
    try {
        response = await fetch(apiUrl, {
            signal,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + config.apiKey,
                'Accept': 'text/event-stream, application/json',
            },
            body: JSON.stringify(requestBody),
        });
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw new Error('无法连接模型服务：请检查网络是否可用，或确认该接口允许来自 bilibili.com 的跨域请求（CORS）。原始错误：' + (error?.message || '网络错误'));
    }

    if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        let serverMessage = '';
        try {
            const errorData = JSON.parse(errorText);
            serverMessage = errorData?.error?.message || errorData?.message || '';
        } catch (_) {
            serverMessage = errorText;
        }
        throw new Error(apiErrorMessage(response.status, serverMessage));
    }
    return readAIResponse(response, onProgress);
}
