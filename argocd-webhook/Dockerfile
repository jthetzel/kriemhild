FROM python:3.13-slim
WORKDIR /app
COPY main.py .
USER 65534:65534
ENV PYTHONUNBUFFERED=1
CMD ["python3", "main.py"]
