import { parseTimestamp } from './transcript.js';

function escapeForHtml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderTimestampLinks(html) {
    return html.replace(/\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g, (match, hours, minutes, seconds) => {
        const timestamp = hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
        const seekSeconds = parseTimestamp(timestamp);
        if (seekSeconds === null) return match;
        return `<a href="#" class="bsub-timestamp" data-type="seek" data-video-time="${seekSeconds}" aria-label="跳转至 ${timestamp}">${match}</a>`;
    });
}

export function renderMarkdown(md) {
    if (!md) return '';

    // 1. 转义 HTML 特殊字符，防止 XSS
    let text = escapeForHtml(md.replace(/\0/g, ''));

    // 2. 提取代码块，用占位符暂存
    const codeBlocks = [];
    text = text.replace(/```([\s\S]*?)```/g, (_, code) => {
        const idx = codeBlocks.length;
        codeBlocks.push('<pre class="bsub-md-code"><code>' + code.trim() + '</code></pre>');
        return '\u0000CODEBLOCK' + idx + '\u0000';
    });

    // 3. 行内代码
    text = text.replace(/`([^`]+)`/g, (_, code) => {
        const idx = codeBlocks.push('<code class="bsub-md-inline-code">' + code + '</code>') - 1;
        return '\u0000CODEBLOCK' + idx + '\u0000';
    });

    // 4. 逐行解析：标题 / 列表 / 引用 / 表格 / 分割线
    const lines = text.split('\n');
    const out = [];
    const tableBlocks = [];
    let inUl = false;
    let inOl = false;

    function closeLists() {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (inOl) { out.push('</ol>'); inOl = false; }
    }

    function splitTableRow(line) {
        const trimmed = line.trim();
        if (!trimmed.includes('|')) return null;
        const row = trimmed.replace(/^\|/, '').replace(/\|$/, '')
            .split('|').map(cell => cell.trim());
        return row.length ? row : null;
    }

    function tableAlignment(cell) {
        const token = cell.trim();
        if (!/^:?-{3,}:?$/.test(token)) return null;
        if (token.startsWith(':') && token.endsWith(':')) return 'center';
        if (token.startsWith(':')) return 'left';
        if (token.endsWith(':')) return 'right';
        return '';
    }

    function buildTable(header, alignments, rows) {
        const cellHtml = (tag, cell, index) => {
            const align = alignments[index];
            const attr = align ? ' style="text-align:' + align + '"' : '';
            return '<' + tag + attr + '>' + (cell || '') + '</' + tag + '>';
        };
        const headHtml = '<thead><tr>' + header.map((cell, index) => cellHtml('th', cell, index)).join('') + '</tr></thead>';
        const bodyHtml = rows.length
            ? '<tbody>' + rows.map(row => '<tr>' + header.map((_, index) => cellHtml('td', row[index], index)).join('') + '</tr>').join('') + '</tbody>'
            : '';
        return '<table class="bsub-md-table">' + headHtml + bodyHtml + '</table>';
    }

    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];

        // 表格：表头下一行必须是 Markdown 分隔行，避免误识别普通文本。
        const headerCells = splitTableRow(line);
        const dividerCells = i + 1 < lines.length ? splitTableRow(lines[i + 1]) : null;
        if (headerCells && headerCells.length >= 2 && dividerCells && dividerCells.length === headerCells.length) {
            const alignments = dividerCells.map(tableAlignment);
            if (alignments.every(alignment => alignment !== null)) {
                const rows = [];
                let next = i + 2;
                while (next < lines.length) {
                    const row = splitTableRow(lines[next]);
                    if (!row) break;
                    rows.push(row);
                    next++;
                }
                closeLists();
                const tableIndex = tableBlocks.length;
                tableBlocks.push(buildTable(headerCells, alignments, rows));
                out.push('\u0000TABLE' + tableIndex + '\u0000');
                i = next - 1;
                continue;
            }
        }

        // 标题
        let m = line.match(/^(#{1,6})\s+(.+)$/);
        if (m) {
            closeLists();
            const level = m[1].length;
            out.push('<h' + level + ' class="bsub-md-h' + level + '">' + m[2] + '</h' + level + '>');
            continue;
        }

        // 分割线
        if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
            closeLists();
            out.push('<hr class="bsub-md-hr">');
            continue;
        }

        // 引用 >
        if (line.match(/^&gt;\s?/)) {
            closeLists();
            out.push('<blockquote class="bsub-md-quote">' + line.replace(/^&gt;\s?/, '') + '</blockquote>');
            continue;
        }

        // 无序列表
        if (line.match(/^\s*([-*+]\s+)/)) {
            if (!inUl) { closeLists(); out.push('<ul class="bsub-md-ul">'); inUl = true; }
            out.push('<li>' + line.replace(/^\s*[-*+]\s+/, '') + '</li>');
            continue;
        }

        // 有序列表
        if (line.match(/^\s*(\d+\.\s+)/)) {
            if (!inOl) { closeLists(); out.push('<ol class="bsub-md-ol">'); inOl = true; }
            out.push('<li>' + line.replace(/^\s*\d+\.\s+/, '') + '</li>');
            continue;
        }

        // 空行 → 关闭列表
        if (line.trim() === '') {
            closeLists();
            continue;
        }

        // 普通段落
        closeLists();
        out.push('<p class="bsub-md-p">' + line + '</p>');
    }
    closeLists();

    text = out.join('\n');

    // 先还原表格，再统一处理单元格中的加粗、斜体和时间点。
    text = text.replace(/\u0000TABLE(\d+)\u0000/g, (_, i) => tableBlocks[parseInt(i)]);

    // 5. 行内格式：加粗、斜体
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
    text = text.replace(/(?<!_)_([^_]+)_(?!_)/g, '<em>$1</em>');

    // 6. 将 Markdown 中的时间点转为播放器跳转按钮
    text = renderTimestampLinks(text);

    // 7. 还原代码块
    text = text.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (_, i) => codeBlocks[parseInt(i)]);

    return text;
}
