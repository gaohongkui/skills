# 导入飞书知识库（可选）

只在用户要把文章存进飞书时读这一篇。不涉及飞书就跳过整个文件。

前置：本机 `lark-cli` 已认证（`lark-cli auth status` 能返回用户身份）。下文的 `--as user`
表示以你的用户身份操作。

## 1. 创建文档

产物带 YAML frontmatter，**直接导入会被渲染成 `---` 分隔线加一坨假标题**；此外飞书公式块不支持 `\tag{...}` 编号命令（会报 `degrade_code=2129` 并整条过滤公式）。导入前用跨平台的 `postcheck.mjs --strip-frontmatter --feishu` 一步处理：

```bash
node <skill目录>/scripts/postcheck.mjs --strip-frontmatter --feishu "<输出.md>" "$WORK/clip_body.md"
lark-cli docs +create --as user --doc-format markdown \
  --title "<标题>" --parent-token <知识库节点token> --content @"$WORK/clip_body.md"
```

网络图片会被自动下载转存，`$...$` / `$$...$$` 自动转成飞书公式块。

**必须检查返回的 `warnings` 字段**：出现 `Invalid formula: ...` 意味着有公式被整条过滤，
不能忽略，走下面的修复 SOP。

## 2. 插入元信息块（callout + 原文书签 + tags）

frontmatter 进不了正文，元信息改用飞书原生 callout 放在文档开头。字段取自产物的
`author / site / source / clipped_at / word_count`：

```bash
cat > /tmp/meta_callout.xml << 'XML'
<callout emoji="🔗" background-color="light-blue"><p>作者：<author> ｜ 来源：<site> ｜ 剪藏于 <clipped_at> ｜ 约 <word_count> 字</p><p>Tags：<b>#tag1</b> <b>#tag2</b></p></callout>
<bookmark name="<文章标题>" href="<原文URL>"></bookmark>
XML
lark-cli docs +update --as user --doc <doc_token> --command block_insert_after --block-id 0 --content @/tmp/meta_callout.xml
```

要点：

- `--block-id 0` 就是文档开头；bookmark 紧随 callout，渲染成原文预览卡片。
- callout 子块只支持 p / ol / ul / checkbox 和行内标签，**不能塞 table 或 img**。
- **tags 由 Agent 通读正文后总结**，1–3 个，代表主题 / 方法 / 领域；同一知识库内保持叫法一致，
  方便日后聚合检索。用 `<b>` 加粗。
- 给历史文档补 tag 时，用同样格式只插 Tags 行（emoji 换 🏷️），可附一句话总结。

## 3. 封面（可选）

```bash
lark-cli docs +resource-update --as user --doc <doc_token> --type cover --url "<图片URL>"
```

图片 URL 取产物里的首图（第一个 `![...](url)`）。文档 emoji 图标没有开放 API，只能在飞书界面手动改。

## 4. 回读验证（必做）

```bash
lark-cli docs +fetch --doc <doc_token> --detail with-ids > /tmp/doc_check.json
```

统计回读 XML 里的 `<latex>` 次数、图片数、标题数，与 `<输出>.baseline.json` 比对
（也可以直接用 `node scripts/postcheck.mjs <输出.md> --baseline <输出>.baseline.json` 看本地计数）。
公式数明显偏少 → 用源 markdown 的上下文文本做锚点定位缺失位置 → 走修复 SOP。

## 5. 公式修复 SOP

这是 Agent 判断环节，脚本做不了：

1. **根因**：读 warning 里的未定义命令名（如 `\qquadf`），通常是块级公式内换行被下游拉平拼接所致；
   对照源 markdown 确认。
2. **修复**：把公式内换行替换成空格（LaTeX 换行不承载语义，是安全变换），存成单行 `$$ ... $$` 临时文件。
3. **定位**：在回读 XML 里用公式前后段落的文本做锚点，找到被过滤公式留下的空段落 `<p id="..."></p>`。
4. **写回**：`lark-cli docs +update --as user --doc <doc_token> --command block_replace --block-id <空段落id> --doc-format markdown --content @<修复公式.md>`
5. **验证**：重新 fetch，确认公式块出现且没有新 warning。

## 6. 视觉抽查（默认不做）

截图对比代价大（虚拟渲染定位麻烦），默认只做 XML 层验证。仅当用户明确要求或 XML 验证存疑时：
打开文档 URL，用滚动容器 `scrollTop = scrollHeight * 比例` 定位区域（目录点击、锚点跳转在
headless 下不可靠），截图确认公式与图片渲染。

## 收尾

删掉 `/tmp/clip_out.json`、`/tmp/clip_body.html`、`/tmp/meta_callout.xml` 等临时文件
（clip.mjs 会自动删 `/tmp` 下的输入 HTML）。
