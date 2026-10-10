#!/usr/bin/env python3
"""Thin out the automatic pre-deploy database dumps (docs/CICD.md § 9).

Only files written by deploy.sh are touched: `{dev|prod}_YYYYMMDD_HHMMSS.sql[.gz]`.
Manual dumps (`pre-history-import-*.sql`, `prod_predeploy_*`, README.md) never match.
Each environment is thinned on its own:

  younger than 2 days   every dump
  2 – 14 days           the newest dump of each calendar day
  14 – 56 days          the newest dump of each ISO week
  56 – 365 days         the newest dump of each month
  older than 365 days   none

The newest dump of an environment is always kept. With --apply, kept dumps still stored
as plain `.sql` are gzipped (a `.sql.gz` restores with `gunzip -c FILE | psql ...`).
Without --apply it only prints the decision for every file.

Run: rotate-backups.py <dir> [--apply] [--now YYYYMMDD_HHMMSS]
"""
import argparse
import gzip
import os
import re
import shutil
import sys
from datetime import datetime, timedelta

AUTO_DUMP = re.compile(r'^(dev|prod)_(\d{8}_\d{6})\.sql(\.gz)?$')
TIERS = (
    (timedelta(days=2), lambda ts: ('all', ts)),
    (timedelta(days=14), lambda ts: ('day', ts.date())),
    (timedelta(days=56), lambda ts: ('week', ts.isocalendar()[:2])),
    (timedelta(days=365), lambda ts: ('month', (ts.year, ts.month))),
)


def decide(names, now):
    """Map each automatic dump name to True (keep) / False (delete); other names are absent."""
    dumps = {}
    for name in names:
        match = AUTO_DUMP.match(name)
        if match:
            ts = datetime.strptime(match.group(2), '%Y%m%d_%H%M%S')
            dumps.setdefault(match.group(1), []).append((ts, name))

    keep = {}
    for entries in dumps.values():
        entries.sort(reverse=True)  # newest first: the first dump seen in a bucket is its newest
        seen = set()
        for index, (ts, name) in enumerate(entries):
            bucket = next((key(ts) for limit, key in TIERS if now - ts < limit), None)
            keep[name] = index == 0 or (bucket is not None and bucket not in seen)
            if bucket is not None:
                seen.add(bucket)
    return keep


def gzip_in_place(path):
    tmp = path + '.gz.tmp'
    with open(path, 'rb') as src, gzip.open(tmp, 'wb') as dst:
        shutil.copyfileobj(src, dst)
    os.replace(tmp, path + '.gz')
    os.remove(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dir')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--now', help='YYYYMMDD_HHMMSS, for tests')
    args = parser.parse_args()

    now = datetime.strptime(args.now, '%Y%m%d_%H%M%S') if args.now else datetime.now()
    decisions = decide(os.listdir(args.dir), now)
    deleted = kept = 0
    for name in sorted(decisions):
        path = os.path.join(args.dir, name)
        if decisions[name]:
            kept += 1
            print(f'KEEP   {name}')
            if args.apply and name.endswith('.sql'):
                gzip_in_place(path)
        else:
            deleted += 1
            print(f'DELETE {name}')
            if args.apply:
                os.remove(path)
    mode = 'applied' if args.apply else 'dry run'
    print(f'Backups: {kept} kept, {deleted} deleted ({mode})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
