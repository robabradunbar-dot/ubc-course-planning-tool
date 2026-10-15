"""Published-rule fixtures exercise grade boundaries and conditional credit."""
import unittest
from unittest.mock import patch

import server

TABLE_HTML = """
<h2>Advanced Placement</h2><table>
<tr><td>High school subject</td><td>UBC course granted (including credits)</td></tr>
<tr><td>Calculus AB or subscore of AB in Calculus BC</td><td>MATH_V 100 (3)</td></tr>
<tr><td>Calculus BC</td><td>MATH_V 100 (3) and MATH_V 101 (3)</td></tr>
<tr><td>Biology</td><td>BIOL_V 1st-year level (8), with exemption from BIOL_V 111, BIOL_V 121, and BIOL_V 180</td></tr>
<tr><td>Physics 1</td><td>No credit</td></tr>
<tr><td>Economics: Microeconomics</td><td>ECON_V 101 (3); or ECON_V 1st-year level (3) for the Bachelor of International Economics degree</td></tr>
<h2>British-patterned education</h2><table>
<tr><td>Mathematics (Further)</td><td>MATH_V 100 (3) and MATH_V 101 (3)</td></tr>
<tr><td>Mathematics</td><td>No credit</td></tr></table>
<h2>International Baccalaureate</h2><table>
<tr><td>High school subject</td><td>Minimum IB score</td><td>UBC course granted (including credits)</td></tr>
<tr><td>Biology HL</td><td>6</td><td>BIOL_V 1st-year level (8), with exemption from BIOL_V 112, BIOL_V 121, and BIOL_V 180</td></tr>
<tr><td>Physics HL</td><td>5</td><td>PHYS_O 1st-year level (6) With a minimum grade of 6, credit will be granted as PHYS_O 112 (3) and PHYS_O 122 (3).</td></tr>
<tr><td>Math Analysis and Approaches SL</td><td>Not applicable</td><td>No credit</td></tr>
<tr><td>Theory of Knowledge</td><td>A or B</td><td>PHIL_V 1st-year level (6)</td></tr>
</table>""".replace('<h2>British-patterned', '</table><h2>British-patterned')


class TransferCreditTests(unittest.TestCase):
    def setUp(self):
        self.tables = server.parse_transfer_tables(TABLE_HTML)

    def rule(self, source, subject):
        return next(row for row in self.tables[source] if row["subject"] == subject)

    def evaluate(self, source, subject, score, campus="vancouver", **kwargs):
        return server.evaluate_transfer_credit(self.rule(source, subject), source, campus, score, **kwargs)

    def test_parser_uses_row_scores_and_keeps_entire_published_conditions(self):
        self.assertEqual(len(self.tables["AP"]), 5)
        self.assertEqual(self.rule("IB", "Biology HL")["minimumScore"], "6")
        self.assertIn("exemption", self.rule("AP", "Biology")["awardText"])
        with self.assertRaises(ValueError):
            server.parse_transfer_tables("<h2>Page unavailable</h2>")

    def test_ap_qualifies_at_four_and_returns_two_distinct_courses_once(self):
        for score in ("4", "5"):
            result = self.evaluate("AP", "Calculus BC", score)
            self.assertEqual(result["credits"], 6)
            self.assertEqual([award["code"] for award in result["awards"]], ["MATH_V 100", "MATH_V 101"])
        self.assertEqual(self.evaluate("AP", "Calculus BC", "3")["outcome"], "below-minimum")
        self.assertEqual(self.evaluate("AP", "Physics 1", "5")["credits"], 0)

    def test_ib_threshold_diploma_and_general_credit_never_grant_exempt_courses(self):
        self.assertEqual(self.evaluate("IB", "Biology HL", "5", ib_diploma="yes")["credits"], 0)
        result = self.evaluate("IB", "Biology HL", "6", ib_diploma="yes")
        self.assertEqual(result["credits"], 8)
        self.assertEqual(result["awards"], [{"code": "BIOL_V 1st-year level", "credits": 8, "kind": "general"}])
        self.assertEqual(self.evaluate("IB", "Biology HL", "7", ib_diploma="no")["outcome"], "review")
        self.assertEqual(self.evaluate("IB", "Math Analysis and Approaches SL", "7", ib_diploma="yes")["credits"], 0)

    def test_bie_exception_uses_general_economics_credit(self):
        self.assertEqual(self.evaluate("AP", "Economics: Microeconomics", "4")["outcome"], "review")
        bie = self.evaluate("AP", "Economics: Microeconomics", "4", program="faculty:Vancouver School of Economics", specialization="bie")
        self.assertEqual(bie["awards"][0]["kind"], "general")
        self.assertEqual(bie["credits"], 3)
        other = self.evaluate("AP", "Economics: Microeconomics", "4", program="faculty:Arts", specialization="other")
        self.assertEqual(other["awards"][0]["code"], "ECON_V 101")

    def test_higher_score_replaces_award_instead_of_adding_to_it(self):
        low = self.evaluate("IB", "Physics HL", "5", campus="okanagan", ib_diploma="yes")
        high = self.evaluate("IB", "Physics HL", "6", campus="okanagan", ib_diploma="yes")
        self.assertEqual(low["awards"][0]["kind"], "general")
        self.assertEqual([award["code"] for award in high["awards"]], ["PHYS_O 112", "PHYS_O 122"])
        self.assertEqual(high["credits"], 6)

    def test_letter_grades_and_invalid_scores(self):
        self.assertEqual(self.evaluate("IB", "Theory of Knowledge", "B", ib_diploma="yes")["credits"], 6)
        self.assertEqual(self.evaluate("IB", "Theory of Knowledge", "C", ib_diploma="yes")["credits"], 0)
        self.assertEqual(self.evaluate("A-level", "Mathematics (Further)", "A")["credits"], 6)
        self.assertEqual(self.evaluate("A-level", "Mathematics (Further)", "C")["credits"], 0)
        for source, subject, score in (("AP", "Biology", "6"), ("IB", "Biology HL", "8"), ("IB", "Theory of Knowledge", "5")):
            with self.subTest(source=source, score=score), self.assertRaises(ValueError):
                self.evaluate(source, subject, score, ib_diploma="yes")

    def test_campus_tables_are_fetched_separately_and_cached(self):
        server.transfer_credit_tables.cache_clear()
        try:
            with patch("server.get", return_value=TABLE_HTML.encode()) as get:
                server.transfer_credit_tables("vancouver")
                server.transfer_credit_tables("vancouver")
                server.transfer_credit_tables("okanagan")
                self.assertEqual(get.call_count, 2)
                self.assertNotEqual(get.call_args_list[0].args[0], get.call_args_list[1].args[0])
        finally:
            server.transfer_credit_tables.cache_clear()


if __name__ == "__main__":
    unittest.main()
