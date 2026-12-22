/* 把 guandan.html 里的 <script src="rules.js"> / <script src="ai-engine.js"> 展开成内联源码。
   测试/模拟工具靠正则抓 <script> 块丢进 VM 跑, 无法加载外部 src。
   HEAD 旧版规则/AI 内联、没有这些标签, 于是原样返回 —— 新旧版可用同一套工具对比。
   顺序: rules 先, ai-engine 后; 都塞进主 <script> 块开头, 与其他 let 全局同作用域。
   read(name) 取对应版本的 rules.js / ai-engine.js 源码; 不传就读工作区。对比旧版(git 版本或目录)时
   必须传, 否则旧版 html 也会被塞进工作区的 AI, 新旧 AI 一模一样, 对比结果恒为 50%。 */
const fs = require('fs');
const path = require('path');

const workTree = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function inlineRules(html, read) {
    read = read || workTree;
    const hasRules = /<script src="rules\.js"><\/script>/.test(html);
    const hasAI = /<script src="ai-engine\.js"><\/script>/.test(html);
    if (!hasRules && !hasAI) return html;
    const inject = (hasRules ? read('rules.js') : '') + '\n' + (hasAI ? read('ai-engine.js') : '');
    return html
        .replace(/<script src="rules\.js"><\/script>/, '')
        .replace(/<script src="ai-engine\.js"><\/script>/, '')
        .replace(
            /<script>([\s\S]*?function newGame[\s\S]*?)<\/script>/,
            (m, body) => '<script>\n' + inject + '\n' + body + '</script>'
        );
}

module.exports = { inlineRules };
