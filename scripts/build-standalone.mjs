// 產生 standalone.html：把 js/ 全部包進一個檔案，讓使用者直接雙擊就能開啟（仍需網路載入 three.js）。
// 用法：npm run build。修改 js/ 或 index.html 後要重新產生。
import { readFileSync, writeFileSync } from 'node:fs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const LOCAL = { './engine.js': 'engine', './diagram.js': 'diagram', './timetable.js': 'timetable' };

/** 把一個 ES 模組改寫成回傳匯出物件的函式；three 改為在函式內動態載入 */
function wrap(file, isAsync = false) {
  const names = [];
  const code = read(file)
    .replace(/^import (.+) from '(.+)';$/gm, (_, what, from) => {
      const source = LOCAL[from] ?? `await import('${from}')`;
      return what.startsWith('* as ') ? `const ${what.slice(5)} = ${source};` : `const ${what} = ${source};`;
    })
    .replace(/^export \{ (.+) \};$/gm, (_, list) => (names.push(...list.split(', ')), ''))
    .replace(/^export (const|function\*?) (\w+)/gm, (_, kind, name) => (names.push(name), `${kind} ${name}`));
  if (/^(import|export) /m.test(code)) throw new Error(`${file} 有無法處理的 import/export 寫法`);
  return `${isAsync ? 'async ' : ''}() => {\n${code}\nreturn { ${names.join(', ')} };\n}`;
}

const main = wrap('js/main.js').replace("import('./view3d.js')", 'view3d()');
const bundle = [
  `const timetable = (${wrap('js/timetable.js')})();`,
  `const engine = (${wrap('js/engine.js')})();`,
  `const diagram = (${wrap('js/diagram.js')})();`,
  `const view3d = ${wrap('js/view3d.js', true)};`,
  `(${main})();`,
].join('\n');
if (/['"]\.\/\w+\.js['"]/.test(bundle) || bundle.includes('</script')) throw new Error('仍有未處理的本機引用');

const html = read('index.html')
  .replace(/^<script>\/\* 雙擊開啟[^\n]*\n/m, '')
  .replace('<script type="module" src="./js/main.js"></script>', () => `<script type="module">\n${bundle}\n</script>`)
  .replace('<!doctype html>', '<!doctype html>\n<!-- 由 scripts/build-standalone.mjs 產生，請勿直接修改 -->');
if (html.includes('src="./js/')) throw new Error('index.html 的載入方式已變更');
if (process.argv.includes('--check')) {
  if (read('standalone.html') !== html) throw new Error('standalone.html 已過期，請執行 npm run build');
  console.log('standalone.html 與原始碼一致');
} else {
  writeFileSync(new URL('../standalone.html', import.meta.url), html);
  console.log('已產生 standalone.html');
}
