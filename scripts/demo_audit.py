"""Generate an offline, searchable audit from the two field notes and local verification table."""
from collections import Counter
from html import escape
from pathlib import Path
import re

if __package__:
    from .demo_audit_links import find_refs
else:
    from demo_audit_links import find_refs

DOCS = Path(__file__).resolve().parents[1] / "docs"
URL = re.compile(r"\[([^\]]+)\]\((https?://[^)]+)\)")
STATES = ("已接", "演示", "部分", "待补", "外链")


def records(filename, count):
    part = None
    bottom = False
    for line in (DOCS / filename).read_text("utf-8").splitlines():
        if line.startswith("## "):
            part = line[3:].strip().split("（")[0]
            bottom = part == "页底核对"
        if bottom and line.startswith("### "):
            part = line[4:].strip().split("（")[0].split(" · ")[0]
            part = {"数据分析与运行报告": "数据分析"}.get(part, part)
        if part and line.startswith("| "):
            cells = line.strip("| ").split(" | ")
            if len(cells) == count and cells[0] not in {"分组", "实际打开的页面", "参考栏目", "栏目"}:
                yield part, *[cell.strip() for cell in cells], *(["页底与交互" if bottom else "内页"] if count == 2 else [])


def label(text):
    return URL.sub(r"\1", text).replace("\x60", "")


def link(text):
    """Keep each station link separate and escape any surrounding text."""
    result = []
    offset = 0
    for found in URL.finditer(text):
        result.append(escape(label(text[offset:found.start()])))
        if found[2].startswith(("http://127.0.0.1:", "https://demo.kuaikongiot.cn/")):
            result.append('<a target="_blank" rel="noopener noreferrer" href="{}">{}</a>'.format(
                escape(found[2]), escape(found[1])))
        else:
            result.append(escape(found[1]))
        offset = found.end()
    result.append(escape(label(text[offset:])))
    return "".join(result)


def local_entry(content):
    """One or more leading Markdown links, separated by 、, then explanatory text."""
    offset = 0
    while match := URL.match(content, offset):
        offset = match.end()
        if content[offset:offset+1] != "、" or not URL.match(content, offset + 1):
            break
        offset += 1
    return (content[:offset], content[offset:].strip()) if offset else ("—", content)


def note_button(refs, label=None):
    if not refs:
        return '<span class="unlinked">未关联</span>'
    ids = ",".join(map(str, refs))
    caption = label if label is not None else f"笔记 {len(refs)}"
    return f'<button class="source" type="button" aria-haspopup="dialog" data-refs="{ids}">{escape(caption)}</button>'


def overview(rows):
    """Count each menu path once, using its current status after applying updates."""
    parts = dict.fromkeys(row[0] for row in rows)
    counts = Counter()
    for part, _, state, *_ in rows:
        if not part or state not in STATES:
            raise ValueError(f"无法统计栏目或进度 {part} / {state}")
        for key in ((part, state), (part, ""), ("", state), ("", "")):
            counts[key] += 1

    def summary_row(part):
        cells = [f'<th scope="row">{escape(part or "合计")}</th>']
        for state in (*STATES, ""):
            count = counts[part, state]
            text = "0"
            if count:
                caption = f'{part or "全部栏目"} · {state or "全部进度"} · {count} 项'
                text = (f'<button type="button" data-part="{escape(part)}" data-status="{state}" '
                        f'aria-label="{escape(caption)}">{count}</button>')
            cells.append(f'<td>{text}</td>')
        return "<tr>" + "".join(cells) + "</tr>"

    headings = "".join(f'<th scope="col" data-status="{state}">{state}</th>' for state in STATES)
    return ('<table aria-label="按栏目和进度统计的菜单条目数"><thead><tr><th scope="col">栏目</th>'
            + headings + '<th scope="col">合计</th></tr></thead><tbody>'
            + "".join(summary_row(p) for p in parts) + "</tbody><tfoot>" + summary_row("") + "</tfoot></table>")


def main():
    first = list(records("快控功能对照-20261217.md", 5))
    observations = list(records("快控二次核对.md", 2))
    changes = {}
    for _, part, title, status, content in records("综合站演示与验收.md", 4):
        if (part, title) in changes:
            raise ValueError(f"重复的本轮更新 {part} / {title}")
        changes[part, title] = status, *local_entry(content)
    additions = [(p, group, title, state, *local_entry(note)) for _, p, group, title, state, note in
                 records("综合站演示与验收.md", 5)]
    assert len(first) == 169
    assert not set(row[:3] for row in first).intersection(row[:3] for row in additions)
    assert len({row[:3] for row in additions}) == len(additions)
    assert not set(changes).difference((p, title) for p, group, title, *_ in first)
    rows = []
    for index, (part, group, title, state, addr, details) in enumerate(first + additions):
        update = (part, title) in changes
        if update:
            state, addr, details = changes[part, title]
        name = title if group == "—" else group + " / " + title
        rows.append((part, name, state, details, addr, "本轮" if update else "新增" if index >= len(first) else "首轮",
                     find_refs(part, group, title, observations)))
    decisions = list(records("综合站演示与验收.md", 6))
    menu = ''.join('<option>{}</option>'.format(escape(x)) for x in dict.fromkeys(x[0] for x in rows + observations))
    table = []
    for kind, entries in [("audit", [(p, name, scope, note, "", "", []) for p, name, note, scope in observations]), ("menu", rows)]:
        for p, name, state, note, url, source, refs in entries:
            record = source + "　" + note_button(refs) if kind == "menu" else ""
            table.append('<tr data-kind="{}" data-part="{}" data-status="{}" data-source="{}"><td>{}</td><td>{}</td><td>{}</td><td class="detail">{}</td><td>{}</td><td>{}</td></tr>'.format(
                kind, escape(p), escape(state), source, escape(p), link(name), escape(state), escape(label(note)), link(url), record))
    for _, part, keyword, addr, reference, local, acceptance in decisions:
        refs = [i for i, (p, item, *_) in enumerate(observations) if p == part and keyword in item]
        assert refs, (part, keyword)
        table.append('<tr data-kind="decision" data-part="{}"><td>{}</td>'
                     '<td>{}</td>'
                     '<td>{}</td><td class="detail">{}</td><td>{}</td><td>{}</td></tr>'.format(
                         escape(part), escape(part), note_button(refs, keyword), escape(reference),
                         escape(local), escape(acceptance), link(addr)))
    layout = LAYOUT.replace("{{paths}}", str(len(rows))).replace("{{additions}}", str(len(additions)))
    layout = layout.replace("{{overview}}", overview(rows)).replace("{{first}}", str(len(first)))
    layout = layout.replace("{{parts}}", str(len({row[0] for row in rows})))
    page = layout.replace("{{decisions}}", str(len(decisions))).replace("{{menu}}", menu).replace("{{table}}", "\n".join(table)).replace(
        "{{bottom}}", str(sum(r[-1] == "页底与交互" for r in observations))).replace(
        "{{observations}}", str(len(observations))).replace("{{changes}}", str(len(changes)))
    (DOCS / "快控与汇能逐项对照.html").write_text(page, encoding="utf-8")
    print(len(rows), "menu paths,", len(observations), "observations,", len(changes), "local updates,",
          sum(bool(row[-1]) for row in rows), "menu paths linked to notes")


LAYOUT = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>汇能智能 · 快控功能核对</title>
<style>
:root{color-scheme:dark;--bg:#101b26;--surface:#192a39;--rule:#31475a;--key:#88ccff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:#ecf3fc;font:15px/1.65 "Microsoft YaHei UI",sans-serif}
main{padding:24px clamp(16px,3.6vw,88px);max-width:1900px;margin:auto}
h1{font-size:26px;line-height:1.4;margin:0 0 6px}p{color:#b2c6d9;margin:0 0 18px;font-size:14px}
nav,.tools{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}nav{border-bottom:1px solid #415267}
button,select,input{font:inherit;color:inherit;border:1px solid #47627b;background:var(--surface);padding:5px 10px}
button,select{cursor:pointer}button{border:0;border-bottom:3px solid transparent;background:none;font-weight:600;padding:10px 6px}
button[aria-pressed=true]{color:var(--key);border-color:var(--key)}
input{width:min(350px,100%)}.tools{margin:14px 0;gap:8px}output{margin-left:auto;font-variant-numeric:tabular-nums}
section{overflow:auto;height:calc(100dvh - 240px);min-height:420px;background:var(--surface);border-top:1px solid var(--rule)}
table{border-collapse:separate;border-spacing:0;width:100%;text-align:left}thead{position:sticky;top:0}
th{font-size:14px;color:#b8d0e5;background:#23394b}td,th{border-bottom:1px solid var(--rule);padding:11px 14px;vertical-align:top;white-space:nowrap}
td:nth-child(5):has(a~a){max-width:170px;white-space:normal}td:nth-child(5) a{display:inline-block}td:nth-child(2){max-width:310px;min-width:180px;white-space:normal;font-weight:600}td.detail{white-space:normal;min-width:340px;color:#d6e4ee;line-height:1.75;width:64%}
td:last-child{color:#a7bed0;font-size:13px}a{color:var(--key);text-underline-offset:4px}tr:hover td{background:#20374b}
[data-status=待补] td:nth-child(3),#overview [data-status=待补]{color:#ffb485}
[data-status=已接] td:nth-child(3),#overview [data-status=已接]{color:#60d2a8}
[data-status=演示] td:nth-child(3),#overview [data-status=演示]{color:#8ccfff}
[data-status=部分] td:nth-child(3),#overview [data-status=部分]{color:#fad47e}
body[data-kind=audit] :is(th,td):nth-child(n+5),body[data-kind=audit] #status{display:none}
body[data-kind=decision] #status{display:none}
body[data-kind=decision] td:is(:nth-child(3),:nth-child(4),:nth-child(5)){white-space:normal;width:27%;min-width:220px}
body[data-kind=decision] td:nth-child(2){min-width:115px}
dialog{width:min(820px,94vw);max-height:83dvh;padding:0 20px 12px;background:var(--surface);color:inherit;border:1px solid #557488}
dialog::backdrop{background:rgba(4,13,23,.7)}
dialog form{position:sticky;top:0;display:flex;gap:12px;align-items:center;background:var(--surface);padding:12px 0;border-bottom:1px solid var(--rule)}
dialog h2{font-size:18px;flex:1;margin:0}dialog button{padding:4px 10px;background:#30485d;border:0}
dialog h3{font-size:15px;margin-bottom:4px;color:var(--key)}dialog p{color:#e3eef7}
body:not([data-kind=menu]) #linked{display:none}
.unlinked{color:#b8cadb}
.source{font:inherit;color:var(--key);padding:0;border:none;text-align:left}.source:hover{text-decoration:underline}
#overview{height:auto;min-height:0;overflow:visible;margin-top:14px;background:none;border:none}
#overview p{margin:0 0 10px}
#overview table{table-layout:fixed;font-variant-numeric:tabular-nums;background:var(--surface);text-align:center}
#overview thead{z-index:1}
#overview :is(td,th){padding:0;min-width:0;max-width:none;font-size:14px;vertical-align:middle}
#overview th{height:36px}
#overview th:first-child{width:19%;text-align:left;padding-left:14px}
#overview td{color:#829bb1;font-weight:400}
#overview tbody th{background:inherit;color:#e0eaf4;font-weight:500}
#overview tbody tr:hover{background:#20374b}
#overview button{width:100%;height:36px;border:0;padding:0;font-size:15px;color:#ecf3fc}
#overview :is(td,th):last-child{border-left:1px solid #415267}
#overview tfoot :is(th,td){background:#23394b}
#overview button:is(:hover,:focus-visible){text-decoration:underline;text-underline-offset:4px;background:#30485d;outline:1px solid var(--key);outline-offset:-2px}
[hidden]{display:none!important}
@media(max-width:760px){section{height:68vh}main{padding:16px}button{font-size:14px}.tools{flex-wrap:wrap}td,th{padding:8px}td.detail{min-width:270px}td:nth-child(2){min-width:140px}}
@media(max-width:600px){
  nav{gap:0 8px}nav button{padding:7px 2px}
  body[data-kind=overview] main>p:first-of-type{display:none}
  #overview p{font-size:13px}
  #overview th:first-child{width:64px;padding-left:5px}
  #overview :is(td,th){font-size:13px}
  #overview button{height:40px;font-size:14px}
  .tools select{max-width:100%}
}
</style></head><body data-kind="audit"><main>
<h1>快控与汇能逐项对照</h1>
<p>内部研发记录 · 2026 年 12 月 21 日。快控内页按可见字段与操作记录，一条记录可能涉及多个页签。首轮 {{first}} 条菜单路径，本轮补录 {{additions}} 条。含重复入口及测试页，笔记数量不代表完成率。</p>
<nav><button data-view="overview" aria-pressed="true">差距总览</button><button data-view="audit" aria-pressed="false">快控实测　{{observations}} 条</button><button data-view="bottom" aria-pressed="false">其中页底与交互　{{bottom}} 条</button><button data-view="menu" aria-pressed="false">汇能对照　{{paths}} 项</button><button data-view="change" aria-pressed="false">本轮更新　{{changes}} 项</button><button data-view="added" aria-pressed="false">新增菜单　{{additions}} 项</button><button data-view="decision" aria-pressed="false">设计取舍　{{decisions}} 项</button></nav>
<section id="overview" aria-label="差距总览" hidden>
<p>{{parts}} 个栏目，共 {{paths}} 项，含本轮更新的 {{changes}} 项及补录的 {{additions}} 项。深链接适用于包含相应模块的新构建，运行版本和权限以各站为准。已接表示有对应操作入口，演示包含本机试算，外链单列。点数字查看清单。</p>
{{overview}}
</section>
<div id="list">
<div class="tools"><button class="source" id="back" type="button" hidden>返回差距总览</button><input id="query" type="search" placeholder="搜索名称、字段、操作或待补内容" aria-label="搜索"><select id="part" aria-label="参考栏目"><option value="">全部栏目</option>{{menu}}</select>
<select id="status" aria-label="汇能进度"><option value="">全部进度</option><option>待补</option><option>部分</option><option>演示</option><option>已接</option><option>外链</option></select>
<select id="linked" aria-label="笔记关联"><option value="">全部笔记状态</option><option value="1">有实测笔记</option><option value="0">未关联笔记</option></select>
<button class="source" type="button" id="clear" hidden>清空筛选</button><output aria-live="polite"></output></div>
<section><table><thead><tr><th>参考栏目</th><th>页面或操作</th><th id="column">汇能进度</th><th id="caption">可见字段、筛选和操作</th><th>本机入口</th><th>记录</th></tr></thead><tbody>{{table}}</tbody></table></section>
<p id="note"></p>
</div>
<dialog aria-labelledby="notes-title"><form method="dialog"><h2 id="notes-title"></h2><button autofocus>关闭</button></form><div id="notes"></div></dialog>
<script>
const $=id=>document.querySelector(id), rows=Array.from(document.querySelectorAll('#list tbody tr')), views=document.querySelectorAll('[data-view]')
let mode='audit'
function filter(){
  let count=0
  const needle=$('#query').value.toLowerCase().trim(),part=$('#part').value,status=$('#status').value,audit=mode==='audit'||mode==='bottom'
  const decision=mode==='decision'
  const linked=$('#linked').value
  $('#clear').hidden=!(needle||part||status||linked)
  document.body.dataset.kind=decision?'decision':audit?'audit':'menu'
  for(const r of rows){
    r.hidden=r.dataset.kind!==document.body.dataset.kind||(mode==='bottom'&&r.dataset.status!=='页底与交互')||(mode==='change'&&r.dataset.source!=='本轮')||(mode==='added'&&r.dataset.source!=='新增')||
      (linked!==''&&Boolean(r.querySelector('.source'))!==(linked==='1'))||
      (!!part&&r.dataset.part!==part)||(!audit&&!!status&&r.dataset.status!==status)||!r.textContent.toLowerCase().includes(needle)
    if(!r.hidden) count++
  }
  $('output').textContent=count?'当前 '+count+' 条':'没有匹配项'
  const columns=decision?['参考栏目','查看实测','快控可见做法','汇能当前做法','下一步验收目标','本机入口']:
    ['参考栏目','页面或操作',audit?'核对范围':'汇能进度',audit?'可见字段、筛选和操作':'汇能能力与限制','本机入口','更新 / 快控实测']
  document.querySelectorAll('#list th').forEach((el,i)=>el.textContent=columns[i])
  $('#note').textContent=decision?'点击第二列可回看实测。下一步验收目标是研发建议。前端观察不涉及对方后端架构判断。':audit?'仅核对演示账号的可见页面，未执行远控、提交设置、发送消息或验证后台计算。':'首轮记录于 12 月 17 日。新增菜单指 12 月 21 日新发现的快控入口。已接表示汇能有可操作入口，演示包含本机试算，部分表示仍有缺项。'
  $('#list section').scrollTo(0,0)
}
function show(next,cell){
  const returning=!$('#overview').hidden&&next===mode
  for(const x of views)x.setAttribute('aria-pressed',String(x.dataset.view===next))
  $('#overview').hidden=next!=='overview'
  $('#list').hidden=next==='overview'
  if(next==='overview'){
    document.body.dataset.kind='overview'
    return
  }
  if(cell||!returning){
    $('#linked').value=''
    $('#status').value=cell?.dataset.status||''
  }
  mode=next
  $('#back').hidden=!cell
  if(cell){
    $('#query').value=''
    $('#part').value=cell.dataset.part
    $('#back').onclick=()=>{show('overview');cell.focus()}
  }
  filter()
  if(cell)$('#back').focus()
}
for(const e of views)e.onclick=()=>show(e.dataset.view)
for(const cell of document.querySelectorAll('#overview button'))cell.onclick=()=>show('menu',cell)
const auditRows=rows.filter(r=>r.dataset.kind==='audit'),dialog=$('dialog')
for(const btn of document.querySelectorAll('[data-refs]'))btn.onclick=()=>{
  const row=btn.closest('tr')
  $('#notes-title').textContent=row.dataset.part+' · '+row.cells[1].innerText
  $('#notes').replaceChildren()
  for(const id of btn.dataset.refs.split(',')){
    const cells=auditRows[Number(id)].cells
    const head=document.createElement('h3'),note=document.createElement('p')
    head.textContent=cells[1].textContent+'　·　'+cells[2].textContent
    note.textContent=cells[3].textContent
    $('#notes').append(head,note)
  }
  dialog.showModal()
  dialog.scrollTop=0
}
$('#clear').onclick=()=>{
  for (const e of document.querySelectorAll('.tools input,.tools select'))e.value=''
  filter()
  $('#query').focus()
}
$('.tools').oninput=filter
show(Array.from(views).find(v=>v.dataset.view===location.hash.slice(1))?.dataset.view||'overview')
</script></main></body></html>"""

if __name__ == "__main__":
    main()
