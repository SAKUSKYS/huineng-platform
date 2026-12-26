"""Desktop-only inbox for the operator of the website. No read endpoint is exposed."""
from contextlib import closing
from datetime import datetime
import sqlite3

from website.inquiries import DATABASE


def read_rows(database, search="", pending=False):
    if not database.is_file():
        return []
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        return db.execute("""SELECT * FROM inquiries WHERE (handled=0 OR ?=0)
           AND instr(lower(name||company||phone||email||category||message||id||
                     CASE category WHEN 'software-demo' THEN '申请软件演示' ELSE '' END),lower(?))>0
           ORDER BY created DESC,rowid DESC LIMIT 500""", (int(pending), search.strip())).fetchall()


def main():
    import tkinter as tk
    from tkinter import messagebox, ttk
    from tkinter.scrolledtext import ScrolledText

    app = tk.Tk()
    app.title("汇能智能  ·  官网留言")
    app.geometry("1080x670")
    app.minsize(720, 470)
    app.option_add("*Font", ("Microsoft YaHei UI", 10))
    style = ttk.Style(app)
    style.configure("Treeview", rowheight=32, font=("Microsoft YaHei UI",10))
    bar = ttk.Frame(app, padding=12)
    bar.pack(fill="x")
    search = tk.StringVar()
    pending = tk.BooleanVar(value=False)
    status = tk.StringVar()
    ttk.Label(bar, text="官网留言", font=("Microsoft YaHei UI",16,"bold")).pack(side="left", padx=(0,22))
    ttk.Label(bar, text="搜索").pack(side="left")
    edit = ttk.Entry(bar, width=24, textvariable=search)
    edit.pack(side="left", padx=8)
    ttk.Checkbutton(bar, text="仅待跟进", variable=pending, command=lambda: refresh()).pack(side="left")
    ttk.Button(bar, text="刷新", command=lambda: refresh()).pack(side="left",padx=10)
    ttk.Label(bar, textvariable=status).pack(side="right")
    pane = ttk.Frame(app, padding=(12,0,12,0))
    pane.pack(fill="both", expand=True)
    tree = ttk.Treeview(pane, columns=("状态","提交时间","称呼","公司","需求类型"), show="headings", selectmode="browse")
    scroll = ttk.Scrollbar(pane, orient="vertical", command=tree.yview)
    tree.configure(yscrollcommand=scroll.set)
    scroll.pack(side="right", fill="y")
    tree.pack(fill="both", expand=True)
    for title, width in zip(tree["columns"], (80,165,115,220,230)):
        tree.heading(title, text=title, anchor="w")
        tree.column(title, width=width, minwidth=60, anchor="w")
    tree.tag_configure("new", foreground="#005daf")
    bottom = ttk.Frame(app, padding=12)
    bottom.pack(fill="x")
    details = ScrolledText(bottom, height=9, wrap="word", relief="flat", padx=12,pady=8)
    details.pack(fill="x", pady=(0,10))
    rows = {}
    def category(row):
        return "申请软件演示" if row["category"] == "software-demo" else row["category"]

    def select(*_):
        row = rows.get(tree.focus())
        body = "暂无符合条件的留言。" if not row else (
            f"{row['name']}　{row['company']}　　{row['id']}\n电话 / 微信　{row['phone']}　　邮箱　{row['email'] or '未填写'}\n"
            f"{category(row)}\n\n{row['message'] or '未填写需求描述'}")
        details.configure(state="normal")
        details.delete("1.0","end")
        details.insert("end",body)
        details.configure(state="disabled")
        action.configure(text="恢复待跟进" if row and row["handled"] else "标记已跟进", state="normal" if row else "disabled")

    def refresh(*_):
        try:
            records = read_rows(DATABASE, search.get(), pending.get())
        except sqlite3.Error:
            status.set("读取失败，请稍后刷新")
            return
        selected = tree.focus()
        rows.clear()
        tree.delete(*tree.get_children())
        for row in records:
            rows[row["id"]] = row
            tree.insert("", "end", iid=row["id"], tags=() if row["handled"] else ("new",), values=(
                "已跟进" if row["handled"] else "待跟进", datetime.fromtimestamp(row["created"]).strftime("%Y-%m-%d %H:%M"),
                row["name"],row["company"],category(row)))
        if records:
            current = selected if selected in rows else records[0]["id"]
            tree.selection_set(current)
            tree.focus(current)
            tree.see(current)
        status.set(f"显示 {len(rows)} 条" + (" · 最近 500 条" if len(rows)==500 else ""))
        select()

    def toggle():
        row = rows.get(tree.focus())
        if row:
            try:
                with closing(sqlite3.connect(DATABASE.as_uri()+"?mode=rw",uri=True)) as db, db:
                    db.execute("UPDATE inquiries SET handled=? WHERE id=?", (int(not row["handled"]), row["id"]))
            except sqlite3.Error:
                messagebox.showerror("官网留言","保存失败，请刷新后再试。")
            refresh()

    action=ttk.Button(bottom,command=toggle)
    action.pack(side="right")
    ttk.Label(bottom,text="汇能智能（温州）有限公司　·　仅本机查看").pack(side="left")
    tree.bind("<<TreeviewSelect>>",select)
    edit.bind("<Return>",refresh)
    refresh()
    app.mainloop()


if __name__ == "__main__":
    main()
