import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('probe', pathlib.Path(__file__).with_name('parse-hash-probe.py'))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
DRV = '/nix/store/' + 'a' * 32 + '-opentdf-go-modules.drv'
GOOD = 'sha256-e6hJwtfQxIXHm+RGcKNpMQbmwWrbNz2NUPkvW9EAPAE='
LOG = f"error: hash mismatch in fixed-output derivation '{DRV}':\n         specified: {probe.FAKE}\n            got:    {GOOD}\n"


class ProbeTests(unittest.TestCase):
    def test_exact(self):
        self.assertEqual(probe.extract('building...\n' + LOG, DRV), GOOD)

    def test_refuse(self):
        for bad in ['', 'error: download failed', LOG + LOG, LOG.replace(DRV, DRV + 'x'), LOG.replace(probe.FAKE, GOOD), LOG.replace(GOOD, probe.FAKE), LOG.replace(GOOD, GOOD[:-2] + 'F='), LOG.replace('got:', 'other:')]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                probe.extract(bad, DRV)


if __name__ == '__main__':
    unittest.main(verbosity=2)
