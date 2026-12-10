# Course Campus

Local course-planning dashboard. It distinguishes lectures from discussion components and uses public UBC Course Search data as a planning reference. A basic search spans the public catalogue; Advanced Search begins with campus, then loads only that campus's undergraduate faculties, schools, programs, and specializations. BIE remains available as one supported Vancouver specialization. “Undecided” performs a faculty-level search without claiming a specialization requirement.

## Dashboard navigation

Home contains the course finder and **View all courses**, which browses the public catalog across both campuses and winter terms, nine results at a time. Calendar contains the weekly calendar, selected component, schedule scenarios, classes in calendar, and previously taken classes. UBC Ready contains registration readiness and transfer credits. Degree Audit has its own tab. All views share the same saved planner state, planning-data warning, and compact sources footer; switching tabs does not reload or reset your records. Named-course links in the audit and academic record return to Home and search that course.

Degree Audit shares campus, faculty, specialization, year, and course-scope selections with the course finder. Its **Starting term** is a separate saved planning preference, supports winter and summer terms, and does not change course-search filters. Delivery mode remains only in the course finder.

In Calendar, dragging a course shows green outlines at its published alternative times. The calendar expands to include early or evening options. Drop onto a single compatible section to move directly; all its published meeting days update, and linked components are retained. When multiple sections share the outlined time or another required component must change, **Change meeting time** opens to finish the choice. Dropping onto a day outside an outline opens the day-filtered menu; the same menu is available in Selected Component. Edits replace meeting components in the active plan only; cancelling a drag or dialog leaves records unchanged. Unavailable sections are excluded for the nearest term and shown as reference options for future planning. Conflicts use the existing solve-now/solve-later flow. The public reference dataset supports winter meeting lookups; summer edits show a message rather than inventing section times.

Meeting edits can retain overlaps between a course's own lecture, discussion, or lab, as well as conflicts with other courses. Conflicting blocks appear side by side with warning signs and the normal solve-now/solve-later dialog. A direct drag changes the chosen component without changing another component's section or appending a second lecture. Solve Now offers section changes for internal conflicts; it does not delete required components to resolve them.

## Start from the terminal

When you open this project folder in VS Code, the **Start UBC planner server** task checks for updates on the current branch's upstream, usually `origin/main`, before starting the server. It accepts fast-forward updates and preserves local commits and files. If Git is offline, authentication fails, or the update would overwrite your work, the task reports the problem in its terminal and continues with your local checkout.

The startup terminal shows whether your local commits match the upstream, how far they differ, and whether you have uncommitted file changes. If the GitHub CLI (`gh`) is signed in with access to the repository, it also shows the account that last updated the tracked GitHub branch, such as the person who pushed or merged a pull request.

If VS Code prompts, choose **Allow Automatic Tasks in Folder**. You can also enable it with **Tasks: Manage Automatic Tasks in Folder** in the Command Palette. The task uses `planner-data` for saved schedules. If its port is already occupied, it leaves the server running. Use **Tasks: Terminate Task** or Control-C in the task terminal to stop it.

The same launcher can be used from Terminal (it finds a working Python 3.10+ installation, including uv-managed Python):

```bash
cd "/Users/robertabra-dunbar/UBC Course Planning Tool"
bash .vscode/start-server.sh
```

To check for upstream updates from Terminal before starting, run `bash .vscode/start-server.sh --sync`.

To run the server directly instead:

```bash
cd "/Users/robertabra-dunbar/UBC Course Planning Tool"
python3 server.py
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000). Leave that Terminal window open while using the app; press `Control-C` in it to stop the server. The course finder performs read-only requests to UBC's public Course Search through the local server; no credentials are stored. UBC Workday is linked as the official authenticated source, but cannot be fetched by the site without a user-authenticated integration.

## UBC Jupyter coding workspace

Open a terminal inside your UBC coding workspace. Check `python3 --version` (Python 3.10+ is required), then clone this private repository using your own GitHub authentication:

```bash
git clone https://github.com/robabradunbar-dot/ubc-course-planning-tool.git
cd ubc-course-planning-tool
bash scripts/start-jupyter.sh
```

The server uses only Python's standard library; no pip packages or Docker are needed. Keep the terminal running. With Jupyter Server Proxy enabled, open `https://open.jupyter.ubc.ca/user/rabradun/proxy/8000/` (including the trailing slash). The launcher also prints the proxy path from `JUPYTERHUB_SERVICE_PREFIX` when available. API requests are relative to that path, so search, schedule saving, backup restore, and degree checks stay behind the Jupyter proxy. See [Jupyter Server Proxy's URL documentation](https://jupyter-server-proxy.readthedocs.io/en/latest/arbitrary-ports-hosts.html).

If the proxy URL returns 404, check `python3 -m pip show jupyter-server-proxy` and ask UBC workspace support whether forwarding local web servers is enabled. If port 8000 is occupied, run `PLANNER_PORT=8001 bash scripts/start-jupyter.sh` and use `/proxy/8001/` instead. The workspace may stop the server when your session is shut down.

Saved data belongs in `planner-data` inside the workspace. To bring your current schedule across, export it from the local app and import it in the workspace app, or upload `ubcschedule.json` and `ubcschedulebackup.json` into that directory **before opening the planner**. These files are excluded from Git. The workspace and your Mac have separate copies; changes do not automatically sync. Verify that your UBC workspace preserves files between sessions.

## Docker

The included Alpine-based container contains only the Python standard-library server and static application files. Planner data is deliberately excluded from the image and stored in an external mounted directory instead.

```bash
docker compose up --build
```

By default Docker mounts `./planner-data` on the host at `/data` in the container. It contains `ubcschedule.json` and `ubcschedulebackup.json`, so rebuilding or replacing the container does not remove planner data. To choose another host location or port:

```bash
PLANNER_DATA_DIR=/absolute/path/to/ubc-planner-data HOST_PORT=8080 docker compose up --build
```

The Compose service only publishes the application to `127.0.0.1`; open `http://127.0.0.1:8000` (or the selected `HOST_PORT`) locally.

The planner stores one local academic record. Keep it on loopback or behind an authenticated proxy that isolates each user's server and storage. For a Jupyter host other than the one configured by the launcher, set `PLANNER_PUBLIC_ORIGIN` to the browser origin, such as `https://jupyter.example.edu`. UBC data requests use the system's trusted HTTPS certificates. When Python needs a custom CA bundle, set `SSL_CERT_FILE` to the trusted PEM bundle.

Subject names and shorthand are resolved from Course Search's current official subject directory and cached for the server session. For example, `comp sci 110` resolves to Computer Science without maintaining a local alias list. When a shorthand is genuinely ambiguous, the app retains the broader result set and displays the matching official subjects rather than silently selecting one.

The source panel links the official [Vancouver Faculties & Schools directory](https://www.ubc.ca/our-campuses/vancouver/directories/faculties-schools.html) and [Okanagan Faculties & Schools directory](https://ok.ubc.ca/academics/faculties-and-schools/). Their campus scope is paired with the corresponding official Academic Calendar program list to populate the campus-specific selectors.

## Local schedule storage

### Exam and transfer credit

In **UBC Ready → Transfer credits**, choose a credit source and campus, type or select the published exam subject, and choose a score. AP scores, IB numeric scores (with HL/SL in the subject), IB Theory of Knowledge letter grades, and A-level letter grades are supported. For IB, also specify whether you completed the diploma. The app reads the [Vancouver](https://you.ubc.ca/applying-ubc/applied/first-year-credit/) or [Okanagan](https://you.ubc.ca/applying-ubc/applied/first-year-credit-ok/) UBC first-year-credit table and fills the suggested equivalents and total credits. General subject credit is kept separate from named courses; exemptions do not count as completed courses. Below-minimum and no-credit outcomes cannot be saved automatically.

Suggestions default to unconfirmed and retain the score, campus, award components, published rule, and source link in exported/saved data. Set **Confirmed UBC credit** only for credit actually awarded. Duplicate records for the same exam are blocked; overlapping named credit needs review before confirmation. Use **Enter an assessed award manually** for an existing assessment that differs from the suggestion. Other exams and post-secondary courses remain manual because they require institution-specific assessment; their scores or grades can also be recorded. The published lists are not exhaustive, so an unlisted subject does not mean it is ineligible.

The application recommendation uses the current campus/program audit: complete exact named-course matches suggest **Program credit**; unmatched awards may suggest **Elective credit** when an exact audit lists elective requirements. Mixed awards, program restrictions, and missing or uncertain rules stay **General credit** for review. The explanation is shown beside the application selector, and a manually chosen application is preserved. These are planning suggestions rather than an official determination of category eligibility.

The planner starts with no courses or scenarios. Its source of truth is `ubcschedule.json` in the configured data directory. Each save replaces it atomically and keeps the previous snapshot in `ubcschedulebackup.json`. If the primary is unusable, the app loads the backup. **Restore saved backup** reinstates the backup after earlier saves finish. If another tab has saved a newer version, the app keeps your edits in the current tab and prompts you to export them before reloading.

The files use the same versioned JSON structure as exports and store the planning period, scenarios, course components, completed attempts, transfer credits, degree-audit state, and preferences. Compact saves are limited to 1 MB. Older indented snapshots can still load if the same data fits within that limit.

## Cloudflare Workers

The hosted edition uses the same public UBC endpoints and keeps the current and previous planner saves in the browser. Use **Save and Restore → Export planner data** to move a schedule between devices. The Worker has no schedule storage endpoint and the build copies only the app's public assets and Worker code.

With Python 3.13+, Node.js, and a current version of uv installed, stage, test, and deploy the Worker from an empty directory:

```bash
stage=$(mktemp -d)
python3 scripts/build-cloudflare.py "$stage"
cd "$stage"
uv run pywrangler dev
```

Use `uv run pywrangler deploy --dry-run` to check the bundle. To publish, sign in with Cloudflare or configure a scoped Workers token in the deployment environment and run `uv run pywrangler deploy`. [Cloudflare's Python Worker setup](https://developers.cloudflare.com/workers/languages/python/)
