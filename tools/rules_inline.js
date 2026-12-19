/* 把 guandan.html 里的 <script src="rules.js"> / <script src="ai-engine.js"> 展开成内联源码。
   测试/模拟工具靠正则抓 <script> 块丢进 VM 跑, 无法加载外部 src。
   HEAD 旧版规则/AI 内联、没有这些标签, 于是原样返回 —— 新旧版可用同一套工具对比。
   顺序: rules 先, ai-engine 后; 都塞进主 <script> 块开头, 与其他 let 全局同作用域。 */
const fs = require('fs');
const path = require('path');

const RULES_SRC = fs.readFileSync(path.join(__dirname, '..', 'rules.js'), 'utf8');
const AI_SRC = fs.readFileSync(path.join(__dirname, '..', 'ai-engine.js'), 'utf8');

function inlineRules(html) {
    const hasRules = /<script src="rules\.js"><\/script>/.test(html);
    const hasAI = /<script src="ai-engine\.js"><\/script>/.test(html);
    if (!hasRules && !hasAI) return html;
    const inject = (hasRules ? RULES_SRC : '') + '\n' + (hasAI ? AI_SRC : '');
    return html
        .replace(/<script src="rules\.js"><\/script>/, '')
        .replace(/<script src="ai-engine\.js"><\/script>/, '')
        .replace(
            /<script>([\s\S]*?function newGame[\s\S]*?)<\/script>/,
            (m, body) => '<script>\n' + inject + '\n' + body + '</script>'
        );
}

module.exports = { inlineRules };
