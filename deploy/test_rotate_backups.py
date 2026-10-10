"""Tests for rotate-backups.py. Run: python3 -m unittest deploy/test_rotate_backups.py"""
import gzip
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'rotate-backups.py')
spec = importlib.util.spec_from_file_location('rotate_backups', SCRIPT)
rotate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rotate)

NOW = datetime(2026, 10, 11, 12, 0, 0)


def name(env, ts, ext='.sql'):
    return f'{env}_{ts:%Y%m%d_%H%M%S}{ext}'


def ago(**kw):
    return NOW - timedelta(**kw)


class DecideTest(unittest.TestCase):
    def test_keeps_every_dump_younger_than_two_days(self):
        names = [name('dev', ago(hours=h)) for h in (1, 2, 30, 47)]
        self.assertTrue(all(rotate.decide(names, NOW).values()))

    def test_keeps_newest_dump_per_day_between_two_and_fourteen_days(self):
        day = datetime(2026, 10, 5)  # 6 days before NOW
        older, newer = name('dev', day.replace(hour=9)), name('dev', day.replace(hour=18))
        decisions = rotate.decide([older, newer, name('dev', ago(hours=1))], NOW)
        self.assertTrue(decisions[newer])
        self.assertFalse(decisions[older])

    def test_keeps_newest_dump_per_iso_week_between_two_and_eight_weeks(self):
        monday = datetime(2026, 8, 31, 12)  # ISO week 36, ~6 weeks before NOW
        friday = monday + timedelta(days=4)
        decisions = rotate.decide([name('dev', monday), name('dev', friday), name('dev', ago(hours=1))], NOW)
        self.assertTrue(decisions[name('dev', friday)])
        self.assertFalse(decisions[name('dev', monday)])

    def test_keeps_newest_dump_per_month_up_to_a_year(self):
        early, late = datetime(2026, 3, 1, 12), datetime(2026, 3, 20, 12)
        decisions = rotate.decide([name('dev', early), name('dev', late), name('dev', ago(hours=1))], NOW)
        self.assertTrue(decisions[name('dev', late)])
        self.assertFalse(decisions[name('dev', early)])

    def test_deletes_dumps_older_than_a_year(self):
        old = name('dev', ago(days=400))
        self.assertFalse(rotate.decide([old, name('dev', ago(hours=1))], NOW)[old])

    def test_always_keeps_the_newest_dump_of_an_environment(self):
        only = name('prod', ago(days=500))
        self.assertTrue(rotate.decide([only], NOW)[only])

    def test_thins_each_environment_on_its_own(self):
        day = datetime(2026, 10, 5)
        dev, prod = name('dev', day.replace(hour=18)), name('prod', day.replace(hour=9))
        decisions = rotate.decide([dev, prod, name('dev', ago(hours=1)), name('prod', ago(hours=1))], NOW)
        self.assertTrue(decisions[dev])
        self.assertTrue(decisions[prod])

    def test_compressed_and_plain_dumps_share_buckets(self):
        day = datetime(2026, 10, 5)
        plain, packed = name('dev', day.replace(hour=9)), name('dev', day.replace(hour=18), '.sql.gz')
        decisions = rotate.decide([plain, packed, name('dev', ago(hours=1))], NOW)
        self.assertTrue(decisions[packed])
        self.assertFalse(decisions[plain])

    def test_ignores_manual_dumps(self):
        manual = ['pre-history-import-20260921.sql', 'prod_predeploy_20260928_150809.sql',
                  'prod_predeploy_20260928_150809.dump', 'README.md']
        self.assertEqual(rotate.decide(manual, NOW), {})


class ApplyTest(unittest.TestCase):
    def test_apply_deletes_thinned_dumps_and_gzips_kept_plain_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            day = datetime(2026, 10, 5)
            drop, keep = name('dev', day.replace(hour=9)), name('dev', day.replace(hour=18))
            manual = 'pre-history-import-20260921.sql'
            for n in (drop, keep, manual):
                with open(os.path.join(tmp, n), 'w') as f:
                    f.write(f'-- {n}\n')

            result = subprocess.run(
                [sys.executable, SCRIPT, tmp, '--apply', '--now', f'{NOW:%Y%m%d_%H%M%S}'],
                capture_output=True, text=True, check=True,
            )

            self.assertEqual(sorted(os.listdir(tmp)), sorted([keep + '.gz', manual]))
            with gzip.open(os.path.join(tmp, keep + '.gz'), 'rt') as f:
                self.assertEqual(f.read(), f'-- {keep}\n')
            self.assertIn('1 kept, 1 deleted (applied)', result.stdout)

    def test_dry_run_changes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            day = datetime(2026, 10, 5)
            files = [name('dev', day.replace(hour=9)), name('dev', day.replace(hour=18))]
            for n in files:
                open(os.path.join(tmp, n), 'w').close()
            subprocess.run([sys.executable, SCRIPT, tmp, '--now', f'{NOW:%Y%m%d_%H%M%S}'],
                           capture_output=True, check=True)
            self.assertEqual(sorted(os.listdir(tmp)), sorted(files))


if __name__ == '__main__':
    unittest.main()
