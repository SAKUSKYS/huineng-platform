"""Reproducibility, shift patterns and alarm boundaries of the demonstration feeder."""
from math import hypot, sqrt
from statistics import mean, pstdev
import unittest

from gateway.model import legacy_sampled_values, sampled_values
from monitoring import CURRENT_RULES

THURSDAY = 1_797_436_800_000  # 2026-12-17 00:00 Asia/Shanghai
MINUTE = 60_000
HOUR = 60 * MINUTE


class GatewayLoadProfileTests(unittest.TestCase):
    def test_replaying_unsorted_times_does_not_depend_on_prior_scenario(self):
        ticks = [THURSDAY + i * 2000 for i in range(150)]
        prior = {at: sampled_values(at, 'normal') for at in ticks}
        sampled_values(ticks[-1], 'overload')
        self.assertEqual(sampled_values(ticks[-1], 'offline'), {})
        for at in reversed(ticks):
            self.assertEqual(sampled_values(at, 'normal'), prior[at])
        for key in ('out1.p', 'out2.p', 'out3.p', 'in1.p'):
            trace = [row[key] for row in prior.values()]
            self.assertGreater(len(set(trace)), 5, key)
            self.assertGreater(pstdev(trace), .08, key)
            self.assertLess(max(abs(a-b) for a, b in zip(trace, trace[1:])), 3, key)

    def test_business_hours_lunch_weekend_and_night_have_different_demand(self):
        def average(hour, day=0):
            start = THURSDAY + (day * 24 + hour) * HOUR
            return mean(legacy_sampled_values(start + i * MINUTE, 'normal')['in1.p'] for i in range(60))

        morning = average(10)
        self.assertGreater(morning - average(2), 15)
        self.assertGreater(morning - average(12), 3)
        self.assertGreater(morning - average(10, 3), 7)
        self.assertGreater(average(15) - average(21), 15)
        self.assertNotEqual(morning, average(10, 1))

    def test_single_fault_selectivity_and_measured_phase_balance_over_a_week(self):
        motor = {device + '.' + key for device in ('in1', 'out1') for key in ('i', 'ia', 'ib', 'ic')}
        for minute in range(0, 7 * 1440, 17):
            at = THURSDAY + minute * MINUTE
            for scenario, alarms in [('normal', set()), ('overload', motor),
                                     ('lighting_overload', {'out2.i'}), ('cooling_overload', {'out3.i'})]:
                v = legacy_sampled_values(at, scenario)
                actual = {key for key, (limit, _) in CURRENT_RULES.items() if v[key] > limit}
                self.assertEqual(actual, alarms, (minute, scenario))
                for key in ('ia','ib','ic','i','p'):
                    total = sum(v[f'out{n}.{key}'] for n in range(1,4))
                    self.assertAlmostEqual(v['in1.' + key], total)
                if minute % (17 * 12):
                    continue
                frame = sampled_values(at, scenario)
                for device in ('in1', 'out1', 'out2', 'out3'):
                    kva = frame[device + '.kva']
                    self.assertAlmostEqual(kva, sqrt(3) * v['in1.u'] * v[device + '.i'] / 1000, delta=.001)
                    self.assertAlmostEqual(kva, hypot(frame[device + '.q'], frame[device + '.p']), delta=.001)
                    self.assertEqual(frame[device + '.f'], frame['hv-pt.f'])


if __name__ == '__main__':
    unittest.main()
