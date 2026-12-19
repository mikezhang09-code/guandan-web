/* 把 guandan.html 里的 <script src="rules.js"></script> 展开成内联规则源码。
   测试/模拟工具靠正则抓 <script> 块丢进 VM 跑, 无法加载外部 src。
   HEAD 旧版规则内联、没有这个标签, 于是原样返回 —— 新旧版可用同一套工具对比。 */
const fs = require('fs');
const path = require('path');

const RULES_SRC = fs.readFileSync(path.join(__dirname, '..', 'rules.js'), 'utf8');

function inlineRules(html) {
    const tag = /<script src="rules\.js"><\/script>/;
    if (!tag.test(html)) return html;
    // 移除外部标签, 把规则源码塞进主 <script> 块开头(含 function newGame 的那个),
    // 这样 gameScript() 抓到的单个块里就自带规则函数, 与其他 let 全局同作用域。
    return html.replace(tag, '').replace(
        /<script>([\s\S]*?function newGame[\s\S]*?)<\/script>/,
        (m, body) => '<script>\n' + RULES_SRC + '\n' + body + '</script>'
    );
}

module.exports = { inlineRules };
