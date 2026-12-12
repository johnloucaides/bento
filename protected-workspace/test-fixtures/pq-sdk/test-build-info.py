import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("checker", pathlib.Path(__file__).with_name("check-build-info.py"))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


def good(name="opentdf"):
    mod = checker.MODULES[name]
    return "candidate: go1.26.12\n\tpath\t" + mod + "\n\tmod\t" + mod + "\t(devel)\n" + "".join("\tdep\t" + p + "\t" + v + "\n" for p, v in checker.EXPECTED.items())


class BuildInfoTests(unittest.TestCase):
    def test_expected_modules(self):
        for name in checker.MODULES:
            checker.check(good(name), name)

    def test_rejections(self):
        raw = good()
        for bad in [raw.replace("go1.26.12", "go1.26.11"), raw.replace("go1.26.12", "go1.27.0"), raw.replace("v0.37.0", "v0.27.0"), raw.replace("v0.15.0", "v0.14.0"), raw.replace("v0.45.0", "v0.39.0"), raw.replace("\tdep\t" + checker.BASE + "sdk\tv0.37.0\n", ""), raw + "\t=>\t../sdk\t(devel)\n", raw + "\tdep\t" + checker.BASE + "sdk\tv0.37.0\n", good("otdfctl"), "", raw.replace("\tmod\t", "\tmissing\t")]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                checker.check(bad, "opentdf")


if __name__ == "__main__":
    unittest.main(verbosity=2)
