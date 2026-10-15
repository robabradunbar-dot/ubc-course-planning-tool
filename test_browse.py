"""Ensure browsing the entire catalog stays paginated and bounded."""
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import server


class CatalogBrowseTests(unittest.TestCase):
    def setUp(self):
        server.catalog_browse_page.cache_clear()

    def tearDown(self):
        server.catalog_browse_page.cache_clear()

    @staticmethod
    def source_fixture(counts):
        def get(url):
            args = parse_qs(urlparse(url).query)
            key = (args["academic_period"][0], args["campus"][0])
            total = counts.get(key, 0)
            page = int(args["page"][0])
            start, end = page * 10, min((page + 1) * 10, total)
            cards = ''.join(
                f'<article class="relative shadow ubc-card"><span class="field--name-title">Course {i}</span>'
                f'Course Code: TEST_V {100+i}<div data-course-id="{key[0]}-{i}"></div></article>'
                for i in range(start, end)
            )
            return (f"Displaying {start+1} - {end} of {total} courses" + cards).encode()
        return get

    def test_browse_page_crosses_source_page_campus_and_term_boundaries(self):
        groups = [(term, campus) for campus in server.CAMPUSES for term in server.TERMS]
        counts = {
            (str(server.academic_period(term, campus)), str(server.CAMPUSES[campus]["id"])): count
            for (term, campus), count in zip(groups, (12, 3, 5, 0))
        }
        with patch("server.get", side_effect=self.source_fixture(counts)):
            pages = [server.browse_all_courses(page) for page in (1, 2, 3)]
            expected = [
                (f"{server.academic_period(term, campus)}-{i}", term, campus)
                for (term, campus), count in zip(groups, (12, 3, 5, 0)) for i in range(count)
            ]
            actual = [(course["id"], term, campus) for page in pages for course, term, campus in page[0]]
            self.assertEqual(actual, expected)
            self.assertEqual([len(page[0]) for page in pages], [9, 9, 2])
            self.assertTrue(all(page[1] == 20 and page[3] == 3 for page in pages))
            self.assertEqual(server.browse_all_courses(999)[2], 3)

    def test_large_catalog_fetches_only_requested_pages_and_caches_them(self):
        counts = {
            (str(server.academic_period(term, campus)), str(server.CAMPUSES[campus]["id"])): 10_000
            for campus in server.CAMPUSES for term in server.TERMS
        }
        with patch("server.get", side_effect=self.source_fixture(counts)) as get:
            result = server.browse_all_courses(2)
            self.assertEqual(len(result[0]), 9)
            self.assertEqual(result[1], 40_000)
            self.assertEqual(get.call_count, 5)  # Four initial counts and one additional source page.
            server.browse_all_courses(2)
            self.assertEqual(get.call_count, 5)

    def test_empty_catalog_is_a_valid_empty_first_page(self):
        with patch("server.get", side_effect=self.source_fixture({})):
            self.assertEqual(server.browse_all_courses(1), ([], 0, 1, 1))


if __name__ == "__main__":
    unittest.main()
