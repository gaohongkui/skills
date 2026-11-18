(async () => {
  // 网页懒渲染触发器：滚动 + 图片懒加载 + 知乎公式懒渲染
  // 在浏览器页面上下文执行，返回 JSON 诊断
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // 1. 整页粗滚一遍（触发图片/内容懒加载）
  const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
  for (let y = 0; y < document.body.scrollHeight; y += step) {
    window.scrollTo(0, y);
    await sleep(120);
  }
  await sleep(500);

  // 2. 精细触发未渲染公式（知乎 ztext-math、KaTeX/MathJax 空壳）
  const mathPending = () => Array.from(document.querySelectorAll(
    '.ztext-math, .MathJax_Preview + span:not(:has(math)), span[data-latex]:empty'
  )).filter(el => !el.querySelector('math') && !el.querySelector('svg') && !el.querySelector('.katex'));

  for (let round = 0; round < 3; round++) {
    const pending = mathPending();
    if (pending.length === 0) break;
    for (const el of pending) {
      el.scrollIntoView({ block: 'center' });
      await sleep(120);
    }
    await sleep(600);
  }

  // 3. 图片懒加载兜底：把 data-src 类属性提升为 src（静态抓取时未滚动到的情况）
  let lazyFixed = 0;
  for (const img of document.querySelectorAll('img')) {
    const real = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('data-lazy-src');
    if (real && (!img.getAttribute('src') || img.getAttribute('src').startsWith('data:'))) {
      img.setAttribute('src', real);
      lazyFixed++;
    }
  }

  // 4. 诊断统计
  const spans = document.querySelectorAll('.ztext-math');
  let rendered = 0;
  for (const s of spans) if (s.querySelector('math')) rendered++;
  const content = document.querySelector('.Post-RichTextContainer, .RichText, #js_content, article');
  return JSON.stringify({
    zhihuMath: spans.length ? `${rendered}/${spans.length}` : 'n/a',
    lazyFixed,
    contentLen: content ? content.outerHTML.length : 0,
    docLen: document.documentElement.outerHTML.length,
  });
})()
