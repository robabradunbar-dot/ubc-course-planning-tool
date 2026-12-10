FROM python:3.12-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PLANNER_DATA_DIR=/data \
    PLANNER_HOST=0.0.0.0 \
    PLANNER_PORT=8000

WORKDIR /app
COPY server.py app.js index.html styles.css favicon.svg ./

VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD wget -qO- http://127.0.0.1:8000/ >/dev/null || exit 1

CMD ["python", "-B", "server.py"]
