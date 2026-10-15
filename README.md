# UBC Course Planning Tool

Local course-planning dashboard. It distinguishes lectures from discussion components and uses public UBC Course Search data as a planning reference. A basic search spans the public catalogue; Advanced Search begins with campus, then loads only that campus's undergraduate faculties, schools, programs, and specializations. BIE remains available as one supported Vancouver specialization. “Undecided” performs a faculty-level search without claiming a specialization requirement.

## Start from the terminal

When you open this project folder in VS Code, the **Start UBC planner server** task starts the server automatically. If VS Code prompts, choose **Allow Automatic Tasks in Folder**. You can also enable it through the Command Palette: **Tasks: Manage Automatic Tasks in Folder**. The task uses `planner-data` for saved schedules and skips startup if its port is already occupied. Stop it with **Tasks: Terminate Task** or Control-C in its dedicated terminal.

The same launcher can be used from Terminal (it finds a working Python 3.10+ installation, including uv-managed Python):

```bash
cd "/Users/robertabra-dunbar/UBC Course Planning Tool"
bash .vscode/start-server.sh
```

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

Subject names and shorthand are resolved from Course Search's current official subject directory and cached for the server session. For example, `comp sci 110` resolves to Computer Science without maintaining a local alias list. When a shorthand is genuinely ambiguous, the app retains the broader result set and displays the matching official subjects rather than silently selecting one.

The source panel links the official [Vancouver Faculties & Schools directory](https://www.ubc.ca/our-campuses/vancouver/directories/faculties-schools.html) and [Okanagan Faculties & Schools directory](https://ok.ubc.ca/academics/faculties-and-schools/). Their campus scope is paired with the corresponding official Academic Calendar program list to populate the campus-specific selectors.

## Local schedule storage

The planner begins with no courses and no schedule scenarios. Its source of truth is `ubcschedule.json` beside `server.py`: the local server loads it when the page opens and atomically rewrites it whenever planner data changes. Before replacing that file, it saves the prior valid snapshot as `ubcschedulebackup.json`. If the primary file is missing or invalid, the app automatically loads the backup; if neither snapshot can be used, it opens as a new planner. Use **Restore saved backup** to deliberately reinstate the backup. Both files use the same versioned JSON structure as an export and include the selected planning period, scenarios, course components, completed-course attempts, transfer credits, degree-audit state, and search preferences. They stay on this computer, are excluded from Git, and are never sent to UBC or GitHub. Browser storage is only a short-term recovery cache.
