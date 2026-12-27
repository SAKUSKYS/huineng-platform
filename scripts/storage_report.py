"""Estimate readings per day and optionally inspect a single existing customer DB."""

import argparse
from contextlib import closing
from pathlib import Path
import sqlite3


TABLES = (
    "received_stream", "received_frame", "received_recent", "received_load",
    "received_sample", "received_energy", "received_alarm", "history_device_receipt",
)


def report(path, counts):
    if not path.is_file():
        raise ValueError("请指定现有客户库。")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA query_only = ON")
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("BEGIN")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "received_stream" not in tables:
            raise ValueError("该库没有网关接收表，请检查客户实例和上报模式。")
        size = db.execute("PRAGMA page_size").fetchone()[0]
        pages = db.execute("PRAGMA page_count").fetchone()[0]
        free = db.execute("PRAGMA freelist_count").fetchone()[0]
        print(f"整库逻辑容量 {size * pages / 2**20:,.2f} MiB，其中空闲页 {size * free / 2**20:,.2f} MiB")
        if counts:
            for table in TABLES:
                if table in tables:
                    # Only fixed table names can reach this query.
                    count = db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                    print(f"  {table:<24} {count:>12,} 行")
            if "history_bucket" in tables:
                for step, label in ((60_000, "分钟"), (3_600_000, "小时")):
                    count, valid, recovered = db.execute("""
                        SELECT count(*), coalesce(sum(n),0), coalesce(sum(replayed),0)
                        FROM history_bucket WHERE step=?
                    """, (step,)).fetchone()
                    print(f"  {label}统计 {count:>12,} 行，有效样本 {valid:,} 条，其中补传 {recovered:,} 条")


def main():
    parser = argparse.ArgumentParser(description="估算每天满帧读数，可选只读统计单个客户库。")
    parser.add_argument("--points", type=int, default=196, help="每帧点数，默认 196")
    parser.add_argument("--interval-ms", type=int, default=2000, help="上报周期，默认 2000 毫秒")
    parser.add_argument("--db", type=Path, help="现有客户 SQLite 库，省略时只计算理论量")
    parser.add_argument("--counts", action="store_true", help="统计各接收表行数，建议在副本上运行")
    args = parser.parse_args()
    if args.points <= 0 or args.interval_ms <= 0:
        parser.error("点数和上报周期须为正整数。")
    if args.counts and not args.db:
        parser.error("--counts 需要 --db。")
    frames = 86_400_000 / args.interval_ms
    print(f"按每帧 {args.points} 点、每 {args.interval_ms} 毫秒一帧估算，"
          f"每天约 {frames:,.2f} 帧、{frames * args.points:,.2f} 个读数。")
    print(f"按每个测点每分钟都有有效值估算，每天最多新增 {args.points * 1440:,} 行分钟统计、"
          f"{args.points * 24:,} 行小时统计。不同粒度的样本数不能相加。")
    if args.db:
        try:
            report(args.db, args.counts)
        except ValueError as error:
            parser.error(str(error))
        except (OSError, sqlite3.Error):
            parser.error("无法只读统计，请检查文件格式、权限和锁状态。")


if __name__ == "__main__":
    main()
