"""Calendar edits fetch only the requested course/campus/term."""
import unittest
import json
from unittest.mock import patch
import server


class MeetingOptionsTests(unittest.TestCase):
    def test_all_section_pages_are_followed_for_large_courses(self):
        def page(section, next_link=None):
            return json.dumps({"data": [{"id": section, "attributes": {"field_section_number": section, "field_days": ["Tuesday"], "field_start_time": "11:00", "field_end_time": "12:00"}}], "links": {"next": next_link}}).encode()
        with patch("server.get", side_effect=[page("001", {"href": server.API + "?page[offset]=50"}), page("002")]) as get:
            result = server.sections.__wrapped__("course-id", "t1", "vancouver")
            self.assertEqual([section["section"] for section in result], ["001", "002"])
            self.assertEqual(result[1]["days"], ["Tue"])
            self.assertEqual(get.call_count, 2)

    def test_saved_course_id_fetches_fresh_sections_without_a_catalog_scan(self):
        fixture = [{"section": "002", "component": "Lecture", "days": ["Tue"], "status": "Open"}]
        with patch.object(server.sections, "__wrapped__", return_value=fixture) as sections, patch("server.catalog_courses") as catalog:
            self.assertEqual(server.calendar_meeting_sections("CPSC_V 110", "t1", "vancouver", "course-id"), fixture)
            sections.assert_called_once_with("course-id", "t1", "vancouver")
            catalog.assert_not_called()

    def test_legacy_record_fallback_filters_exact_course_and_avoids_duplicate_ids(self):
        courses = [{"code": "CPSC_V 110", "id": "correct"}, {"code": "CPSC_V 110", "id": "correct"}, {"code": "MATH_V 110", "id": "wrong"}]
        with patch("server.catalog_courses", return_value=courses), patch.object(server.sections, "__wrapped__", return_value=[]) as sections:
            self.assertEqual(server.calendar_meeting_sections("CPSC_V 110", "t2", "vancouver"), [])
            sections.assert_called_once_with("correct", "t2", "vancouver")

    def test_invalid_or_unpublished_period_never_invents_meeting_times(self):
        cases = [("CPSC_V 110", "s1", "vancouver", "course-id"), ("CPSC_V 110", "t1", "okanagan", "course-id"), ("unknown", "t1", "vancouver", "course-id"), ("CPSC_V 110", "t1", "vancouver", "../file")]
        with patch.object(server.sections, "__wrapped__") as sections:
            for args in cases:
                with self.subTest(args=args), self.assertRaises(ValueError):
                    server.calendar_meeting_sections(*args)
            sections.assert_not_called()


if __name__ == "__main__":
    unittest.main()
