import unittest
from unittest.mock import patch
import runner
class TestSynthetic(unittest.TestCase):
    def test_fixture_does_not_use_rng(self):
        with patch.object(runner.secrets,"SystemRandom",side_effect=AssertionError("QA randomness prohibited")):
            a=runner.trace({"id":"QA","mode":"synthetic"})
        self.assertFalse(a["failed"]);self.assertEqual(a["cardCount"],105)
        self.assertEqual(len(a["results"]),11)
        self.assertEqual(len({r["deckSession"] for r in a["results"]}),11)
        for s,n in runner.SPREADS:
            r=next(r for r in a["results"] if r["spread"]==s)
            self.assertEqual(len(set(c[0] for c in r["cards"])),n)
    def test_deck(self):self.assertEqual(len(set(runner.DECK)),78)
if __name__=="__main__":unittest.main()
