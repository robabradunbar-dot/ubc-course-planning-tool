# UBC Course Planning Tool

Local course-planning dashboard. It distinguishes lectures from discussion components and uses public UBC Course Search data as a planning reference. A basic search spans the public catalogue; Advanced Search begins with campus, then loads only that campus's undergraduate faculties, schools, programs, and specializations. BIE remains available as one supported Vancouver specialization. “Undecided” performs a faculty-level search without claiming a specialization requirement.

Run it locally from this directory:

```bash
python3 server.py
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000). The course finder performs read-only requests to UBC's public Course Search through the local server; no credentials are stored. UBC Workday is linked as the official authenticated source, but cannot be fetched by the site without a user-authenticated integration.

Subject names and shorthand are resolved from Course Search's current official subject directory and cached for the server session. For example, `comp sci 110` resolves to Computer Science without maintaining a local alias list. When a shorthand is genuinely ambiguous, the app retains the broader result set and displays the matching official subjects rather than silently selecting one.

The source panel links the official [Vancouver Faculties & Schools directory](https://www.ubc.ca/our-campuses/vancouver/directories/faculties-schools.html) and [Okanagan Faculties & Schools directory](https://ok.ubc.ca/academics/faculties-and-schools/). Their campus scope is paired with the corresponding official Academic Calendar program list to populate the campus-specific selectors.

## Browser planner storage

The calendar is saved locally in the browser under `ubc-course-finder-planner`; it is not sent to the server or shared with other users. The versioned record stores a selected planning period, individually identified calendar entries, their selected lecture/discussion sections, source timestamps, reference status, completed-course attempts, and search preferences. It validates and migrates older calendar data when possible, ignores malformed data safely, and synchronizes the latest valid state between open tabs. Clearing browser site data clears this local planner record.
