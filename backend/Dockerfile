FROM python:3.14-slim

WORKDIR /srv/backend
COPY backend/pyproject.toml ./
COPY backend/app ./app
RUN pip install --no-cache-dir . \
    && useradd --system --create-home pilot \
    && mkdir /data \
    && chown pilot:pilot /data
COPY docs/inputs/team_delivery_costs_synthetic.json /srv/docs/inputs/team_delivery_costs_synthetic.json

ENV DB_PATH=/data/polet.db PYTHONUNBUFFERED=1
USER pilot
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
